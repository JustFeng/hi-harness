Pod::Spec.new do |s|
  s.name = 'HhComputerUse'
  s.version = '1.0.0'
  s.summary = 'Opt-in iOS screen sharing for paired hi harness devices'
  s.license = 'MIT'
  s.author = 'hi harness'
  s.homepage = 'https://github.com/hi-harness/hi-harness'
  s.platforms = { :ios => '15.1' }
  s.swift_version = '5.9'
  s.source = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '{Core,Host}/*.swift'
end
