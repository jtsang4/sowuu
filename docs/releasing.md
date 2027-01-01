# Releasing

A tag publishes a release, and nobody has to click anything. GitHub builds the app for macOS, Windows
and Linux, each for Intel/AMD (x64) and ARM (arm64), and tests the builds. Then it publishes the npm
package and the [image of the server](server.md#run-the-published-image), and last the release on GitHub.

## Make a release

1. Check that CI is green on `main`.
2. Create and push the tag. The version of the app and of the npm package comes from it, so you do
   not change any `package.json`.

   ```sh
   git switch main && git pull
   git tag v0.1.0
   git push origin v0.1.0
   ```

If a build or a test fails, nothing becomes public. If the reason is outside the code, use **Re-run
failed jobs**, which skips what is already public. If the code is wrong, fix it and use a new version.

The job **apple-silicon** tests the app for Macs with Apple silicon. GitHub has too few of these Macs and
cancels the job when it gets none. The release goes on without this test and shows a warning. Then test
the file on such a Mac, as shown [below](#build-and-test-on-your-own-computer), or re-run the job.

A version with a hyphen, such as `v0.2.0-beta.1`, becomes a pre-release on GitHub and gets the tag
`next` on npm and for the image.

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

The workflow holds no npm token. npm trusts the file `release.yml` of this repository instead ("trusted
publishing"). So whoever can push a tag here can publish the package.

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
   empty and allow `npm publish`.
4. In the same settings, choose to require two-factor authentication and to disallow tokens.
5. In the repository, open **Settings → Secrets and variables → Actions → Variables** and add
   `NPM_PUBLISH` with the value `true`.

From the next tag on, the workflow publishes the package. Do not turn on `NPM_PUBLISH` before you
have pushed the tag of the first version, or npm refuses that version because it exists.

## Set up the image of the server

The workflow publishes the image with its own token, so there is no secret to add. GitHub makes a new
package private. After the first release with an image, open the package `sowuu-server` on your profile
under **Packages**, then **Package settings → Change visibility → Public**. Otherwise a server needs a
login to pull it.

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
  pnpm vp test run apps/desktop/test/{app,terminal}.test.ts packages/cli/test/installed.test.ts
```

### See a notification

The tests end right before the system, because macOS refuses notifications of an app without a certificate. So look at one by hand with a signed
build, which gets a home of its own here. `CSC_NAME` has to be set while you build it.

```sh
export SOWUU_HOME=$(mktemp -d)/home
sowuu=$app/Resources/bin/sowuu
$sowuu init --root "$(dirname $SOWUU_HOME)/context" --name Trial
mkdir -p "$SOWUU_HOME/../kiln" && cd "$SOWUU_HOME/../kiln"
echo '{"name":"kiln","version":"1.0.0","type":"module","sowuu":{"title":"Kiln","api":1,"types":"types.ts","owns":["firing"]}}' > package.json
echo 'export default (ctx) => ctx.type({ id: "firing", title: "Firing", date: { field: "by" }, overview: {}, create: { run: () => ({ title: "Firing", body: "" }) } });' > types.ts
$sowuu ext add "$PWD" --yes
$app/MacOS/Sowuu --user-data-dir="$SOWUU_HOME/../app" &
```

1. In the app, open **Settings**, so that the Overview is not on the screen.
2. Write something that ends in two hours:

   ```sh
   mkdir -p "$SOWUU_HOME/../context/personal/firing/vase"
   printf -- '---\ntitle: Collect the vase\nby: %s\n---\nIt is on the left shelf.\n' "$(date -v+2H +%Y-%m-%dT%H:%M)" \
     > "$SOWUU_HOME/../context/personal/firing/vase/index.md"
   ```

3. Move the mouse now and then. After one to two minutes, macOS asks whether Sowuu may send notifications. Allow it.
4. The notification says "Collect the vase", "Until …", and "It is on the left shelf." A click opens it in the app.
5. If nothing comes, the card on the Overview says why. End with `$sowuu daemon stop` and delete the directory.

After a change to the logo, draw the icon files again: `pnpm --filter @sowuu/desktop icons`.
