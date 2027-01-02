# Another program

On this device, a JSON file teaches Sowuu a command line program that prints a page as Markdown, text or JSON:

```json
{
  "id": "acme",
  "name": "Acme Docs",
  "match": "^https://docs\\.acme\\.example/page/(?<page>\\w+)$",
  "program": "acme-docs",
  "args": ["get", "{page}", "--json"],
  "heading": "page.title",
  "text": "page.body",
  "login": "acme-docs login",
  "loginError": "not logged in"
}
```

- `args` can contain `{url}` and named parts of `match` (`{page:uri}` URL-encodes one).
- `text` and `heading` name dot-separated JSON paths. Leave both out if the program prints text directly.
- `login` is the re-login command, and `loginError` matches what the program prints when login is needed.

Check what the program really prints first, then add the rule and test a page with `keep.ts`:

```sh
sowuu run <directory of this skill>/scripts/rules.ts --add acme.json
```

List rules and allowed programs on this device, or take back permission for a program (copies stay; future checks will
not run it until allowed again):

```sh
sowuu run <directory of this skill>/scripts/rules.ts
sowuu run <directory of this skill>/scripts/rules.ts --revoke acme-docs
```
