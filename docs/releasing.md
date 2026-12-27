# Releasing

A tag starts a release. GitHub builds the app for macOS, Windows and Linux, each for Intel/AMD (x64)
and ARM (arm64), tests the builds, and puts the files into a **draft** release. Nothing is public
until you publish the draft.

## Make a release

1. Check that CI is green on `main`.
2. Create and push the tag. The version of the app and of the npm package comes from it, so you do
   not change any `package.json`.

   ```sh
   git switch main && git pull
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. Wait for the workflow **Release** on the Actions page.
4. Look at the job **apple-silicon**, which tests the app for Macs with Apple silicon. The draft does not
   wait for it. GitHub has too few of these Macs and cancels the job when it gets none. Then use
   **Re-run failed jobs**, or test the file from the draft on such a Mac, as shown
   [below](#build-and-test-on-your-own-computer).
5. Open the draft on the Releases page. Install one file and try it. Edit the notes.
6. Click **Publish release**.
   After the first release, replace the text about building it yourself in `README.md` with a link.
7. If publishing to npm is on, open **Staged Packages** in your account on npmjs.com and approve the
   new version. npm asks for your second factor.

A version with a hyphen, such as `v0.2.0-beta.1`, becomes a pre-release on GitHub and gets the tag
`next` on npm.

If a job fails for a reason outside the code, use **Re-run failed jobs**. If the code is wrong, delete
the draft and the tag, fix the code, and use a new version.

To check a download, put `SHA256SUMS.txt` next to it and run
`shasum -a 256 --check --ignore-missing SHA256SUMS.txt`.

## Set up signing for macOS

Without these secrets the release still works, but macOS blocks the app when it is opened for the
first time. You need a paid membership in the Apple Developer Program.

Add the secrets in the repository under **Settings → Secrets and variables → Actions**.

### Certificate

1. In Xcode, open **Settings → Accounts → Manage Certificates**, click **+** and choose **Developer ID
   Application**. Only the account holder can do this.
2. In Keychain Access, find the certificate under **My Certificates**. Export it together with its
   private key as `certificate.p12` and set a password.
3. Copy the file as text: `base64 -i certificate.p12 | pbcopy`

| Secret                       | Value                    |
| ---------------------------- | ------------------------ |
| `MACOS_CERTIFICATE`          | The text from step 3     |
| `MACOS_CERTIFICATE_PASSWORD` | The password from step 2 |

### Notarisation

Apple checks the signed app for malware. The build waits for the answer, usually some minutes.

1. In App Store Connect, open **Users and Access → Integrations → App Store Connect API → Team Keys**.
2. Create a key with the role **Developer**. Download the `.p8` file. This is possible only once.

| Secret                   | Value                                                             |
| ------------------------ | ----------------------------------------------------------------- |
| `MACOS_NOTARY_KEY`       | The whole content of the `.p8` file, with its first and last line |
| `MACOS_NOTARY_KEY_ID`    | **Key ID** from the list of keys                                  |
| `MACOS_NOTARY_ISSUER_ID` | **Issuer ID** above the list of keys                              |

Delete the `.p12` and `.p8` files from your disk, or keep them in a password manager.

The programs for Windows are not signed. Windows SmartScreen shows a warning until many people have
installed a version.

## Set up npm

The workflow holds no npm token. npm trusts this repository instead ("trusted publishing"). The
workflow can only hand over a package. A person approves it.

npm can trust a repository only for a package that exists. So do this once by hand:

1. Sign in on npmjs.com with an account that uses two-factor authentication.
2. Publish the first version from a clean checkout of its tag:

   ```sh
   pnpm install && pnpm build
   cd packages/cli
   npm pkg set version=0.1.0
   npm login
   npm publish --access public
   git checkout package.json
   ```

3. On npmjs.com, open the package, then **Settings → Trusted Publisher → GitHub Actions**. Enter the
   owner and the name of this repository, and `release.yml` as the workflow. Leave the environment
   empty. `npm stage publish` is the only action it needs.
4. In the same settings, choose to require two-factor authentication and to disallow tokens.
5. In the repository, open **Settings → Secrets and variables → Actions → Variables** and add
   `NPM_PUBLISH` with the value `true`.

From the next tag on, the workflow hands the package to npm. Do not turn on `NPM_PUBLISH` before you
have pushed the tag of the first version, or npm refuses that version because it exists.

## Build and test on your own computer

```sh
pnpm install && pnpm build
pnpm --filter @sowuu/desktop run package                 # for this system
pnpm --filter @sowuu/desktop run package --mac --x64     # for another architecture
```

The result is in `apps/desktop/release`. On macOS, set `CSC_NAME` to the name of a certificate
in your keychain to sign the app, and `APPLE_KEYCHAIN_PROFILE` to a profile of `notarytool` to notarise
it. Test the packaged app with the end-to-end tests:

```sh
app=$PWD/apps/desktop/release/mac-arm64/Sowuu.app/Contents
SOWUU_APP=$app/MacOS/Sowuu SOWUU_COMMAND=$app/Resources/bin/sowuu \
  pnpm vp test run apps/desktop/test/app.test.ts packages/cli/test/installed.test.ts
```

After a change to the logo, draw the icon files again: `pnpm --filter @sowuu/desktop icons`.
