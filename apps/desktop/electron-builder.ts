import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Arch } from "electron-builder";
import type { Configuration } from "electron-builder";

/**
 * `CSC_LINK` is a certificate file, `CSC_NAME` one in the keychain. Without them the app gets a local
 * signature, which macOS needs to run it at all.
 */
const signed = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

export default {
  appId: "com.skemind.sowuu",
  productName: "Sowuu",
  artifactName: "${productName}-${version}-${os}-${arch}.${ext}",
  directories: { output: "release" },
  files: ["out", "package.json"],
  npmRebuild: false,
  publish: null,
  // The package formats for Linux require a homepage.
  extraMetadata: { homepage: `https://github.com/${process.env.GITHUB_REPOSITORY ?? ""}` },
  // The app speaks English and Chinese. This is about the parts that come from Chromium.
  electronLanguages: ["en", "zh"],

  /** The core with the locked dependencies for the target, which may be another system than this. */
  beforePack({ electronPlatformName, arch, packager }) {
    const target = join(packager.projectDir, "release/core", Arch[arch]);
    rmSync(target, { recursive: true, force: true });
    execSync(
      [
        "pnpm --filter sowuu deploy --prod --ignore-scripts",
        "--config.inject-workspace-packages=true --config.node-linker=hoisted",
        `--os=${electronPlatformName} --cpu=${Arch[arch]} "${target}"`,
      ].join(" "),
      { cwd: packager.projectDir, stdio: "inherit" },
    );
  },
  extraResources: [
    { from: "release/core/${arch}/dist", to: "core" },
    {
      from: "release/core/${arch}/node_modules",
      to: "core/node_modules",
      filter: [
        "**/*",
        "!**/.bin{,/**}",
        "!**/*.{map,d.ts,d.mts,d.cts}",
        "!**/{README,CHANGELOG}.md",
        "!npm/{docs,man}{,/**}",
        "!@types{,/**}",
      ],
    },
  ],

  mac: {
    target: ["dmg", "zip"],
    category: "public.app-category.productivity",
    extraResources: [{ from: "build/bin/sowuu", to: "bin/sowuu" }],
    identity: signed ? undefined : "-",
    hardenedRuntime: signed,
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
  },
  dmg: { writeUpdateInfo: false },
  win: {
    target: "nsis",
    extraResources: [{ from: "build/bin", to: "bin", filter: ["sowuu", "sowuu.cmd", "path.ps1"] }],
  },
  // It adds the command to the PATH of the user. On the other systems the app does that at its start.
  nsis: { include: "build/installer.nsh", differentialPackage: false },
  linux: {
    target: ["AppImage", "deb"],
    icon: "build/icon.png",
    category: "Office",
    synopsis: "Personal context for any AI agent",
    maintainer: "Sowuu",
    // `sowuu` is the command line program.
    executableName: "sowuu-desktop",
    syncDesktopName: true,
    extraResources: [{ from: "build/bin/sowuu", to: "bin/sowuu" }],
    extraFiles: [{ from: "build/AppRun", to: "AppRun" }],
  },
  deb: { packageName: "sowuu", fpm: ["build/bin/sowuu-deb=/usr/bin/sowuu"] },
  // The default one needs libfuse2, which current distributions no longer install.
  toolsets: { appimage: "1.0.3" },
} satisfies Configuration;
