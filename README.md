# MMM-Spiski

*MMM-Spiski* is a module for [MagicMirror²](https://github.com/MagicMirrorOrg/MagicMirror) that shows your [Spiski](https://spiski.r3wald.net) lists: shopping lists, to-do lists, checklists.

- Shows the open entries of one or more lists, with quantity and unit.
- Updates within seconds after a change in the app (live updates, with polling as a fallback).
- Read-only: the mirror gets its own Spiski account and only sees the lists you share with it.
- Spiski is end-to-end encrypted. The lists are decrypted on the mirror; the server never sees their content.

## How it works

Spiski has no user names or passwords. An account is a random id plus an encryption key, and both together form the **account code**. Whoever has the account code of your phone can read, change and delete all of your lists.

That code does not belong on a mirror. Instead, the mirror gets an account of its own, and you share single lists with it, without any permission to change them. If the mirror's configuration leaks, only those lists are readable, and nothing can be changed or deleted.

## Installation

Requires Node.js 22 or newer (the version MagicMirror² itself needs). The module has no runtime dependencies, so there is no `npm install` step.

```bash
cd ~/MagicMirror/modules
git clone https://github.com/r3wald/MMM-Spiski
```

The folder must be named `MMM-Spiski`, exactly like this.

### Update

```bash
cd ~/MagicMirror/modules/MMM-Spiski
git pull
```

## Setup

### 1. Create the mirror's account

```bash
cd ~/MagicMirror/modules/MMM-Spiski
npm run create-account
```

This prints the account code of the new account and a configuration block to copy. Keep the code: it cannot be recovered. If it gets lost, create a new account and share the lists again.

The command also looks at `config/config.js` of your MagicMirror and offers to enter the account there:

- If the file has no MMM-Spiski section yet, it offers to add one.
- If it already has MMM-Spiski sections, it offers to replace the account in them. Lists shared with the previous account then show as unavailable until you share them with the new one.
- If there is no `config.js`, it says so and you add the block yourself.

Nothing changes without your confirmation. Before the first change, the command copies the file to `config.js.original`; an existing copy is kept, so it always holds the version before the first change.

### 2. Share a list with the mirror

In the Spiski app, open the list, choose *share*, and **untick all permissions** (check, add, edit) so the mirror can only read. Copy the invite link and redeem it on the mirror:

```bash
export SPISKI_ACCOUNT_CODE="05QHR-6JE1C-…"
npm run join -- "https://spiski.r3wald.net/join/K3M9QZ7T2B8XWPRC4N6DHJFA#k=…&l=…"
```

The `--` passes the link on to the command. Put the link in quotes. The part after `#` carries the key of the list, and without quotes the shell cuts it off. Each invite link works once and expires after seven days.

The command prints the id of the list. Repeat this step for every list the mirror should show. `npm run lists` shows all lists the mirror's account can see.

The three setup commands are npm scripts around `bin/spiski.js`; `node bin/spiski.js --help` lists their options.

### 3. Configure the module

Add the module to the `modules` array in `config/config.js`:

```js
{
  module: "MMM-Spiski",
  position: "top_left",
  config: {
    accountCode: "05QHR-6JE1C-…",
    listIds: ["2b0e0b0c-9d1e-4d57-8f0e-1c3b9a6f4a01"],
  },
},
```

You can add the module several times, for example one list at the top left and another at the bottom right. All instances with the same account code share one connection to the server.

## Configuration options

| Option | Default | Description |
| ------ | ------- | ----------- |
| `accountCode` | `""` | Account code of the mirror's account. If empty, the module reads the environment variable `SPISKI_ACCOUNT_CODE`. |
| `listIds` | `[]` | Ids of the lists to show, in this order. If empty, the module shows every list shared with the mirror, in the order of the list owner. |
| `showChecked` | `false` | Also show checked entries, struck through, below the open ones. |
| `showNotes` | `false` | Show the note of an entry below its name. |
| `maxItems` | `10` | Maximum number of entries per list; the rest is summarized as "+ 3 more". `0` shows all. |
| `updateInterval` | `300` | Seconds between two fallback syncs, at least 10. Changes normally arrive through live updates, so there is rarely a reason to lower this. |
| `apiUrl` | `"https://spiski.r3wald.net"` | Spiski server. Only needed for a different server; must use https. |
| `animationSpeed` | `1000` | Fade duration in milliseconds when the content changes. |

The texts of the module are available in English and German and follow the `language` setting of the mirror.

## Keeping the account code out of the browser

MagicMirror² sends the whole `config.js` to every browser that is allowed to open the mirror (see `ipWhitelist` in your configuration). If your mirror is reachable from other devices, they can read the account code there.

To avoid that, leave `accountCode` out of the configuration and set the environment variable `SPISKI_ACCOUNT_CODE` for the MagicMirror process instead, for example in the `env` section of your pm2 configuration or in the systemd unit. The code then stays in the server process.

The module never sends the account code, keys or encrypted data back to the browser, only the readable lists.

## What the mirror shows when something is wrong

| Situation | Display |
| --------- | ------- |
| Server not reachable | The last known lists stay. After five minutes a small line shows when they were last updated. |
| A list in `listIds` is unknown or no longer shared | "List 2b0e0b0c… is not available" in place of the list. |
| Account code missing, mistyped or not matching the account | A short message instead of the lists. |
| An entry cannot be decrypted | "🔒 not readable" in place of its name. |

Details are in the MagicMirror log, prefixed with `[MMM-Spiski]`.

## Removing the mirror's access

In the Spiski app, stop sharing the list. The list disappears from the mirror with the next sync. The mirror cannot rejoin without a new invite link.

## Developer commands

- `npm install` - Install the development dependencies (ESLint).
- `node --run test` - Run the unit tests. They need no server.
- `node --run lint` - Run linting and formatter checks.
- `node --run lint:fix` - Fix linting and formatter issues.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE.md) file for details.

## Changelog

All notable changes to this project are documented in the [CHANGELOG.md](CHANGELOG.md) file.
