const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { withPodfile, withXcodeProject } = require('expo/config-plugins');

const root = '../modules/hh-computer-use/ios';
const intents = root + '/Widget/SharingIntents.swift';

// Keep sources in the local Expo module. Prebuild regenerates ios/ and the three embedded targets.
module.exports = (config) => {
  // Keep local development builds and all three extensions in the same provisioned group.
  if (process.env.HH_IOS_BUNDLE_IDENTIFIER)
    config.ios.bundleIdentifier = process.env.HH_IOS_BUNDLE_IDENTIFIER;
  const group = 'group.' + config.ios.bundleIdentifier + '.cua';
  config.ios.entitlements['com.apple.security.application-groups'] = [group];
  config.ios.infoPlist.HHCUAAppGroup = group;
  // Xcode 27 rejects the iOS 12.4 deployment target on the RNSVG 15.12 resource bundle.
  config = withPodfile(config, (mod) => {
    const podfile = mod.modResults;
    const hook = 'post_install do |installer|';
    if (!podfile.contents.includes('RNSVG-RNSVGFilters')) {
      if (!podfile.contents.includes(hook)) throw new Error('Missing CocoaPods post_install hook');
      podfile.contents = podfile.contents.replace(
        hook,
        `${hook}
    filters = installer.pods_project.targets.find { |t| t.name == 'RNSVG-RNSVGFilters' }
    filters&.build_configurations&.each do |build|
      build.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.1'
    end`,
      );
    }
    return mod;
  });
  return withXcodeProject(config, async (mod) => {
    // Provisioning evaluates App Groups before custom build variables are expanded.
    const ios = mod.modRequest.platformProjectRoot;
    const template = await readFile(path.join(ios, root, 'Extensions.entitlements'), 'utf8');
    const entitlements = 'HhCUAExtensions.entitlements';
    await writeFile(path.join(ios, entitlements), template.replace('$(HH_CUA_APP_GROUP)', group));
    const project = mod.modResults;
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    const main = project.getFirstProject().firstProject.mainGroup;
    project.addSourceFile(intents, { target: project.getFirstTarget().uuid }, main);

    function extension(name, folder, minimum, sources, suffix = name) {
      const identifier = config.ios.bundleIdentifier + '.' + suffix;
      let [uuid, target] =
        Object.entries(objects.PBXNativeTarget).find(
          ([, t]) => t.name === name || t.name === '"' + name + '"',
        ) ?? [];
      if (!target) {
        const added = project.addTarget(name, 'app_extension', name, identifier);
        target = added.pbxNativeTarget;
        uuid = added.uuid;
        project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', uuid);
      }
      const attributes = project.getFirstProject().firstProject.attributes;
      attributes.TargetAttributes ??= {};
      const signing = (attributes.TargetAttributes[uuid] ??= {});
      signing.SystemCapabilities ??= {};
      signing.SystemCapabilities['com.apple.ApplicationGroups.iOS'] = { enabled: 1 };
      const buildPhase = target.buildPhases
        .map(({ value }) => objects.PBXSourcesBuildPhase[value])
        .find(Boolean);
      for (const source of sources) {
        const file = root + '/' + source + '.swift';
        const reference = project.hasFile(file);
        if (!reference) {
          project.addSourceFile(file, { target: uuid }, main);
          continue;
        }
        // Xcode requires a distinct build file per target even when the source is shared.
        const fileRef = Object.keys(objects.PBXFileReference).find(
          (key) => objects.PBXFileReference[key] === reference,
        );
        if (buildPhase.files.some(({ value }) => objects.PBXBuildFile[value].fileRef === fileRef))
          continue;
        const value = project.generateUuid();
        objects.PBXBuildFile[value] = { isa: 'PBXBuildFile', fileRef };
        buildPhase.files.push({ value, comment: source.split('/').pop() + '.swift in Sources' });
      }
      const list = objects.XCConfigurationList[target.buildConfigurationList];
      for (const { value } of list.buildConfigurations) {
        const { buildSettings } = objects.XCBuildConfiguration[value];
        Object.assign(buildSettings, {
          APPLICATION_EXTENSION_API_ONLY: 'YES',
          CODE_SIGN_ENTITLEMENTS: entitlements,
          HH_CUA_APP_GROUP: '"' + group + '"',
          CURRENT_PROJECT_VERSION: config.ios.buildNumber,
          GENERATE_INFOPLIST_FILE: 'YES',
          INFOPLIST_FILE: '"' + root + '/' + folder + '/Info.plist"',
          IPHONEOS_DEPLOYMENT_TARGET: minimum,
          MARKETING_VERSION: config.version,
          PRODUCT_BUNDLE_IDENTIFIER: '"' + identifier + '"',
          SWIFT_VERSION: '5.0',
          TARGETED_DEVICE_FAMILY: '1',
          ...(folder === 'Widget' && {
            SWIFT_ACTIVE_COMPILATION_CONDITIONS: '"$(inherited) CUA_WIDGET"',
          }),
        });
      }
    }

    extension('HhBroadcast', 'Broadcast', '15.1', [
      'Core/CaptureStore',
      'Core/Preview',
      'Core/FrameEncoder',
      'Core/H264StreamEncoder',
      'Core/FrameProducer',
      'Broadcast/SampleHandler',
    ]);
    extension('HhSharing', 'Widget', '17.0', [
      'Core/CaptureStore',
      'Core/Preview',
      'Core/SharingActivity',
      'Widget/SharingIntents',
      'Widget/SharingWidget',
    ]);
    extension(
      'HhKeyboard',
      'Keyboard',
      '15.1',
      [
        'Core/CaptureStore',
        'Core/Preview',
        'Core/KeyboardInput',
        'Keyboard/KeyboardViewController',
      ],
      'keyboard',
    );
    return mod;
  });
};
