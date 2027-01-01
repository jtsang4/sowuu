# Run a Sowuu sync server

Run one server per data directory. It stores encrypted files and orders revisions. Only a device
with the space key can read the files. A headless client is such a device, so run it on a machine
you trust.

## Start

From the repository root with Docker Compose v2, run

```sh
docker compose up --build -d --wait
curl -fsS http://127.0.0.1:7411/health
docker compose exec -T server cat /data/access-token
```

The server runs as a non-root user. Compose binds the port to loopback and keeps `/data` in a
named volume. [`/health`](#watch-the-server) says whether everything works.

With the [CLI](../README.md#install), you can also run it directly. Set `DATA` to a private,
persistent directory on a local disk. In another terminal, read `$DATA/access-token`.

```sh
sowuu server --data "$DATA" --no-print-token
```

Keep the token private. It allows someone to create a new space. With the token, `GET /v1/spaces`
returns how many spaces exist on the server, so clients can warn before creating a second one. The
CLI prints it on startup unless you use `--no-print-token`. The container prints only its location.

## Run the published image

Every release publishes the server as `ghcr.io/jtsang4/sowuu-server`, for `amd64` and `arm64`. The tag
is the version without `v`, such as `0.5.0`. `latest` is the newest release and `next` the newest
pre-release. The image needs a volume at `/data` and listens on port 7411.

### Coolify

Choose **Docker Compose**, not **Docker Image**. For a single image, Coolify starts the new
container before it stops the old one, and then two servers use the same data directory.

1. In your project, select **New Resource → Docker Compose**, choose the server and paste this:

   ```yaml
   services:
     server:
       image: ghcr.io/jtsang4/sowuu-server:latest
       pull_policy: always
       restart: unless-stopped
       environment:
         - SERVICE_URL_SERVER_7411
       volumes:
         - data:/data
   volumes:
     data:
   ```

2. In the settings of `server`, set the domain with the port of the container, such as
   `https://sync.example.com:7411`. Coolify's proxy adds HTTPS, and devices use the address without
   the port.
3. Deploy. Then open the terminal of the container and run `cat /data/access-token`.
4. Connect the first device as described [below](#https-and-devices).

To keep file chunks in [S3](#use-s3-for-file-chunks), add its variables under `environment`, such as
`SOWUU_S3_URL=${SOWUU_S3_URL:?}`, and enter the values in Coolify.

Coolify can back up the volume under **Backups → Add backup → Storage backup**. Set **Archive behavior**
to **Stop containers during archive**, because the volume holds a database, and send a copy to another
place. Coolify has no button to restore such an archive, so try that once by hand. With S3 for file
chunks, the bucket needs a [matching snapshot](#back-up-restore-and-update).

To update, back up the volume, then restart or deploy the service in Coolify. Because of `pull_policy`, it
gets the newest image each time. A newer server may upgrade the database, and an older one then refuses
to open it. To decide yourself when the version changes, write the version instead of `latest`.

## Watch the server

`GET /health` needs no token. It tries the database, and writes, reads, and deletes a small file where the content is kept:

```json
{
  "status": "ok",
  "version": "0.9.1",
  "started": "2026-12-31T05:42:41.000Z",
  "database": "ok",
  "storage": "ok"
}
```

If a part does not work, it and `status` are `failing`, and the answer has the status code 503. The reason is only in the log of
the server. An answer counts for ten seconds. An image that you build yourself has the version `0.0.0`.

Give this address to a service that tells you about failures. The health check of the container uses `/v1` instead, which only says
that the server answers. Many proxies stop sending requests to a container that fails its check, and devices can still do much
when only the storage has a problem.

## HTTPS and devices

Use a reverse proxy on the same host. Expose only HTTPS. For Apache, enable `ssl`, `proxy` and
`proxy_http`. Add these directives inside the site's TLS virtual host with its certificate and key.

```apache
LimitRequestBody 33554432
ProxyPass / http://127.0.0.1:7411/ timeout=150
ProxyPassReverse / http://127.0.0.1:7411/
```

Preserve the path and Authorization header. Disable response buffering for event streams.
The server sends a ping every 25 seconds. Allow 32 MiB for JSON requests. Each encrypted file
chunk fits in 5 MiB. A revision can reference up to 100,000 chunks.

On the first device, set `SYNC_URL` to the HTTPS origin and `TOKEN` to the server token. Save the
recovery code printed by `connect` separately from your backups.

```sh
curl -fsS "$SYNC_URL/health"
sowuu init
sowuu connect "$SYNC_URL" --token "$TOKEN"
sowuu invite
```

On another device, run `sowuu join` within ten minutes and paste the complete invitation when it asks.
It works once. A script can pass it through standard input. `sowuu join "$INVITATION"` also works, but
other users of that computer can see it in the list of processes. Run `sowuu sync` and check that the same file appears on both devices.

For a headless client, run `sowuu service install` after joining. This starts the daemon now and at
login. On Linux, run `loginctl enable-linger` if you want it to keep running after logout and start
at boot. Run `sowuu daemon restart` in a new terminal if Node or the CLI moves or the login profile changes.
`sowuu service uninstall` stops the service and leaves your data in place. `sowuu update` installs a new
version and restarts the service. A `sowuu server` that you started yourself keeps the old version
until you restart it.

## Use S3 for file chunks

Before starting, create a bucket. Grant read, write and delete access to a dedicated prefix.
Export these variables in the shell that runs Compose or the CLI. Keep them outside the repository.
Use the same settings on every start, update and restore.

| Variable                     | Value                                                                  |
| ---------------------------- | ---------------------------------------------------------------------- |
| `SOWUU_S3_URL`               | HTTPS endpoint including the bucket, without a query string            |
| `SOWUU_S3_ACCESS_KEY_ID`     | Access key ID                                                          |
| `SOWUU_S3_SECRET_ACCESS_KEY` | Secret access key                                                      |
| `SOWUU_S3_REGION`            | Signing region required by the provider, defaults to `auto`            |
| `SOWUU_S3_PREFIX`            | Optional literal prefix such as `sowuu/`, including the trailing slash |

The database and token stay on disk. Changing the settings does not move existing objects.
Keep the server clock accurate for request signatures and invitation expiry. If storage goes
offline, devices keep local changes and retry. Check server logs for the storage response code.

## Back up, restore and update

Back up the whole data directory with the server stopped. With S3, take a matching snapshot of
the bucket prefix before restarting. Keep both parts together in a private location. Set `BACKUP`
to a new archive path outside the repository.

```sh
umask 077
docker compose stop server
docker compose run --rm -T --no-deps --entrypoint tar server -C /data -cf - . > "$BACKUP"
# Take the S3 snapshot here if applicable.
docker compose start server
```

For a restore, keep the original server stopped. Use an empty volume in a fresh Compose project.
Restore the matching S3 objects first. For a CLI installation, use `tar -C "$DATA" -cf "$BACKUP" .`
to back up and `tar -C "$DATA" -xf "$BACKUP"` in an empty directory to restore.

```sh
docker compose build
docker compose run --rm -T --no-deps --entrypoint tar server -C /data -xf - < "$BACKUP"
docker compose up -d --wait
```

Check the restored copy on an isolated address with a fresh device and
`sowuu join --server "$SYNC_URL" --recovery "$RECOVERY_CODE"`. Verify a file and an attachment.
Devices notice that a restored server lacks changes they know of. They compare everything again and
send what is missing. Devices that joined after the backup have to join again.

To update, take a backup, check out the desired version in the same directory, then run
`docker compose up --build -d --wait` and check `/health` again. Keep the project name and volume.
`docker compose down -v` deletes the data volume.

## Retention and privacy

Devices keep the history they have seen for authored files. They clean up superseded collected and
derived files about once a day when idle. The server checks hourly for chunks left unreferenced
for over 24 hours. Monitor disk and bucket usage. Authored history can grow indefinitely.
Keep independent backups of device files too. Deletions sync, and a fresh device gets the latest
revision of each resource.

`sowuu devices --remove` ends the access of a device at once, including open connections and unused
invitations that it made. Run `sowuu recovery-code` as well if the device may know the recovery code.

When a stored chunk is damaged or missing, devices report the resource that needs it and continue with
everything else. They ask for the chunk again about every ten minutes, so restoring it is enough.

The server sees device and space IDs, timing, approximate sizes, revision order, and which
encrypted chunks a revision uses. It can tell when the same resource changes. It cannot read
device names, paths, titles, file contents or plaintext checksums. Devices verify signatures
and encrypted data. A server can still withhold changes. Compare devices directly if you suspect
missing data.
