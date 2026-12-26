import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, mkdtemp, writeFile, rm, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { execFile, spawnSync } from 'node:child_process';
const exec = promisify(execFile);
test(
  'native Pet links reject ambiguous input; local archive preserves directory and rejects links',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-pet-link-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'Probe.swift');
    await writeFile(
      source,
      `
import Foundation
struct BridgeError: Error { let code: String }
@main struct Probe {
 static func main() throws {
  let market = "hiharness://market/open?v=1&registry=demo&kind=pet&source=pets&slug=demo-pet&version=1.0.0"
  guard let ref = MarketAppLink.parse(market), ref["slug"] as? String == "demo-pet", ref["v"] as? Int == 1,
        MarketAppLink.parse(market.replacingOccurrences(of: "demo-pet", with: "demo%2Dpet")) != nil else { fatalError("valid market link") }
  for bad in [market + "&token=sample", market + "&%73ource=pets", market + "#fragment", market + "%00",
     market.replacingOccurrences(of:"demo-pet",with:"bad%FF"), market.replacingOccurrences(of:"demo-pet",with:"%252F"),
     market.replacingOccurrences(of:"demo-pet",with:"../../file"),market.replacingOccurrences(of:"/open?",with:"/a/../open?"),
     market.replacingOccurrences(of:"market/open",with:"market:80/open"),market + String(repeating:"x",count:2048)] {
    guard MarketAppLink.parse(bad) == nil else { fatalError("invalid market link") }
  }
  let valid = "hiharness://pets/import?path=%2Ftmp%2F%E7%89%9B%E6%9D%A5%20local"
  guard case .directory(let path) = try PetAppLinkSource.parse(URL(string: valid)!, scheme: "hiharness"), path == "/tmp/牛来 local" else { fatalError("path") }
  let chatURL = PetAppLinkSource.chatImportURL(URL(string: valid)!, registered: "hiharness-dev")
  guard let chatURL, case .directory(let chatPath) = try PetAppLinkSource.parse(chatURL, scheme: "hiharness-dev"),
        chatPath == path else { fatalError("chat import") }
  guard PetAppLinkSource.chatImportURL(URL(string: valid)!, registered: nil) == nil else { fatalError("unregistered chat import") }
  for invalidChatLink in ["hiharness://settings/pets", "hiharness://pets/import?path=relative", "hiharness://pets/import?petId=11111111-1111-4111-8111-111111111111&releaseId=22222222-2222-4222-8222-222222222222"] {
   guard PetAppLinkSource.chatImportURL(URL(string: invalidChatLink)!, registered: "hiharness") == nil else { fatalError("accepted unsupported chat link") }
  }
  guard case .directory(let form) = try PetAppLinkSource.parse(URL(string: "hiharness://pets/import?path=/tmp/a+b%2Bc")!, scheme: "hiharness"), form == "/tmp/a b+c" else { fatalError("form encoding") }
  guard case .release(_, _) = try PetAppLinkSource.parse(URL(string: "hiharness://pets/import?petId=11111111-1111-4111-8111-111111111111&releaseId=22222222-2222-4222-8222-222222222222")!, scheme: "hiharness") else { fatalError("uuid") }
  for bad in ["hiharness://pets/import?path=relative", "hiharness://pets/import?path=/tmp&path=/etc", "hiharness://pets/import?petId=bad&releaseId=bad", "hiharness://pets/import?path=/tmp&petId=bad", "hiharness://pets/import?path=/tmp%00x", "hiharness://user@pets/import?path=/tmp", "hiharness://pets:80/import?path=/tmp", "hiharness://pets/import?path=/" + String(repeating: "a", count: 17000)] {
   do { _ = try PetAppLinkSource.parse(URL(string:bad)!, scheme: "hiharness"); fatalError("accepted invalid link") } catch {}
  }
  guard case .directory(_) = try PetAppLinkSource.parse(URL(string: "hiharness-dev://pets/import?path=/tmp")!, scheme: "hiharness-dev") else { fatalError("dev scheme") }
  for scheme in ["hiharness-dev", nil] as [String?] {
   do { _ = try PetAppLinkSource.parse(URL(string: valid)!, scheme: scheme); fatalError("accepted foreign scheme") } catch {}
  }
  FileHandle.standardOutput.write(try PetAppLinkSource.archiveDirectory(CommandLine.arguments[1]))
 }
}`,
    );
    const app = join(root, 'probe');
    await exec('swiftc', [
      resolve('apps/desktop/native/PetAppLink.swift'),
      resolve('apps/desktop/native/PetDefinition.swift'),
      resolve('apps/desktop/native/DesktopStorage.swift'),
      resolve('apps/desktop/native/DesktopEdition.swift'),
      resolve('apps/desktop/native/RuntimeLog.swift'),
      source,
      '-o',
      app,
    ]);
    const folder = join(root, '牛来 local');
    await mkdir(join(folder, 'assets'), { recursive: true });
    await writeFile(join(folder, 'pet.json'), '{}');
    await writeFile(join(folder, 'assets', 'pet.png'), 'fixture');
    const result = await exec(app, [folder], {
      encoding: 'buffer',
      env: { ...process.env, TMPDIR: join(root, 'deleted-external-tmpdir') },
    });
    assert.ok(result.stdout.subarray(0, 2).equals(Buffer.from('PK')));
    await rm(join(folder, 'assets', 'pet.png'));
    await symlink(join(folder, 'pet.json'), join(folder, 'assets', 'pet.png'));
    await assert.rejects(exec(app, [folder]));
  },
);

test(
  'Windows accepts both market schemes and keeps existing pet and chat routes',
  {
    skip:
      process.platform !== 'win32' &&
      !/^10\./m.test(spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8' }).stdout ?? ''),
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hh-market-links-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    for (const file of ['WindowsLinks.cs', 'WindowsEdition.cs'])
      await copyFile(join('apps/desktop/native-windows/HH.Desktop.Windows', file), join(dir, file));
    await writeFile(
      join(dir, 'Check.csproj'),
      `<Project Sdk="Microsoft.NET.Sdk">
   <PropertyGroup>
     <TargetFramework>net10.0</TargetFramework>
     <OutputType>Exe</OutputType>
     <Nullable>enable</Nullable>
   </PropertyGroup>
 </Project>`,
    );
    await writeFile(
      join(dir, 'Program.cs'),
      `
using System;
using System.Text.Json;
using HH.Desktop.Windows;

foreach (var scheme in new[]{"hiharness", "hiharness-public"}) {
    var url = scheme + "://market/open?v=1&registry=demo&kind=idea&source=ideas&slug=read%2Dmore&version=1.0.0";
    if (WindowsLink.Parse(url)?.Market is not object reference ||
        JsonSerializer.SerializeToElement(reference).GetProperty("slug").GetString() != "read-more")
        throw new Exception("valid market link");
    foreach (var invalid in new[]{url + "&v=1", url + "#fragment", url + "&script=run", url + "&token=extra",
        url.Replace("read%2Dmore","path%2Ffile"),url.Replace("slug","%73ource"),url.Replace("read%2Dmore","%252f"),
        url.Replace("read%2Dmore","%C0%80"),url.Replace("market/open","market:443/open"),
        url.Replace("/open?","/a/../open?"),url + new string('a',2048)})
        if (WindowsLink.Parse(invalid) != null) throw new Exception("invalid market link");
}
if (WindowsLink.Parse(WindowsLink.Scheme + "://chat") == null ||
    WindowsLink.Parse(WindowsLink.Scheme + "://pets/import?path=C%3A%5Cdemo")?.LocalPath != @"C:\\demo")
    throw new Exception("existing app link");
`,
    );
    await exec('dotnet', ['run', '--project', join(dir, 'Check.csproj')], { timeout: 90000 });
  },
);
