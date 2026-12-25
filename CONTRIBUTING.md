# Working on the add-on

You need Node.js 22.15 or newer.

```sh
npm ci --ignore-scripts
npm run check      # checks the types
npm test           # runs against a stand-in server, never against the real API
npm run package    # builds flatkey-<version>.vsix
```

To try your build, run **Extensions: Install from VSIX...** in VS Code.

- The code is plain JavaScript without a build step. The types stand in comments.
- English texts live in `package.nls.json` and in the calls of `vscode.l10n.t`. Each one needs its Portuguese twin in `package.nls.pt-br.json` or `l10n/bundle.l10n.pt-br.json`. A test finds the missing ones.
- `media/store` holds the pictures of the store page. The package leaves them out, because the store loads them from this repository.
- Never commit an API key.
