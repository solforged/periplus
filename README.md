# periplus

A small, fast browser extension for getting around web pages with the keyboard, for Brave and other Chromium browsers. The default keys follow [Vimium](https://github.com/philc/vimium).

A periplus was a sailor's guide that listed the harbors and landmarks along a coast in the order they come.

- When unsure, a key belongs to the page. Keys do nothing in text fields, editors, and widgets that use the keyboard themselves. On sites with shortcuts of their own, those can come first.
- Nothing leaves the browser. No network requests, no telemetry, no stored data. Searches go to your default search engine.
- Settings are compiled in. They are checked when you build, so a typo fails the build, not the page.
- There are no runtime dependencies, and nothing at all runs on sites you turn off.

## Install

The extension is not in the Chrome Web Store. Your browser loads it from a folder, which needs **Developer mode** in `brave://extensions` (or `chrome://extensions`). Keep it on: the extension reloads itself after an update, and without Developer mode the browser then turns it off.

### With Nix

```sh
nix run github:solforged/periplus -- ~/.local/share/periplus
```

Then choose **Load unpacked** and pick that folder. In the macOS file dialog, `Cmd+Shift+G` lets you type the path. Run the command again to update.

Use this command and not a link into the Nix store, because the browser resolves a link once and never sees an update.

On Linux you can skip **Load unpacked** and start the browser with the extension:

```nix
pkgs.brave.override { commandLineArgs = "--load-extension=/home/you/.local/share/periplus"; }
```

### Without Nix

With [Bun](https://bun.sh) 1.4 or newer:

```sh
bun run build
```

Then choose **Load unpacked** and pick `dist/`.

## Keys

Press `?` for this list in the browser.

| Keys | Action |
| --- | --- |
| `j` `k` `h` `l` | Scroll down, up, left, right. Hold to keep going |
| `d` `u` | Scroll half a page down, up |
| `gg` `G` | Go to the top, bottom |
| `f` | Show a label on everything you can click. Type one to click it |
| `F` | The same, but open the link in a background tab |
| `yf` `yy` | Copy a link's URL, the page's URL |
| `gi` | Focus the first text field |
| `/` `n` `N` | Find in the page, next match, previous match |
| `H` `L` `r` | Back, forward, reload |
| `J` `K` or `gT` `gt` | Previous, next tab |
| `t` `x` `X` | New tab, close tab, restore the last closed tab |
| `o` `O` | Open a URL, bookmark, or history entry, here or in a new tab |
| `T` `b` | Switch tabs, open a bookmark |
| `i` | Pass all keys to the page until `Esc` |

`Esc` closes whatever is open and leaves a text field.

These work in text fields too. Change them in `brave://extensions/shortcuts`:

| Shortcut | Action |
| --- | --- |
| `Alt+Shift+O` | Open the search box of `o` |
| `Alt+Shift+K` | Take the keyboard back from a text field or an iframe |
| `Alt+Shift+P` | Pause periplus in this tab, or resume |

## Settings

The defaults are in [`src/config.ts`](src/config.ts). A build takes changes to them:

| Setting | Meaning |
| --- | --- |
| `hintChars` | Characters for link labels, most comfortable first |
| `scrollStep` | Pixels for one press of `j` or `k` |
| `sites` | How to treat a site, by [match pattern](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns) |
| `keymap` | Commands by the keys you type for them. [`src/shared/commands.ts`](src/shared/commands.ts) lists the commands |

Entries of `sites` and `keymap` are merged with the defaults one by one, and `null` removes one.

```nix
periplus.override {
  settings = {
    scrollStep = 80;
    sites = {
      "https://bank.example/*" = "off";
      "https://mail.example/*".pageKeys = "x";
    };
    keymap = {
      q = "tabClose";
      x = null;
    };
  };
}
```

Without Nix, write the same as JSON and run `bun run build --settings settings.json`.

### Sites with their own shortcuts

A site set to `"off"` gets no script at all. A site with `pageKeys` keeps its own shortcuts: it sees every key first, and periplus acts only on the ones the site leaves alone.

A site shows that it used a key by canceling the event. Some act without doing so, and then a key does two things at once. List such keys in `pageKeys`, and they always go to the site. HEY, muse.ai, and Readwise Reader are set up this way by default.

On these sites, `Alt+Shift+K` gives your next command to periplus. `Alt+Shift+K`, then `f`, shows link labels even if the site uses `f`.

## Permissions

| Permission | Used for |
| --- | --- |
| Access to all sites | Handling keys on the pages you visit |
| `tabs` | Switching between tabs and searching them |
| `scripting` | Link labels inside iframes, highlights for `/`, and starting in tabs that were open before the extension |
| `webNavigation` | Telling which iframes belong to sites you turned off |
| `search` | Searching from `o` with your default search engine |
| `history`, `bookmarks` (optional) | Finding them with `o` and `b` |
| `sessions` (optional) | Restoring a closed tab with `X` |

The optional ones are off until you grant them from the toolbar popup.

## Limits

- Browser pages such as `brave://settings` and the Chrome Web Store don't allow extensions to run.
- Iframes inside web components get no link labels, and `/` doesn't search text inside web components or iframes.
- A button in another site's iframe can't open a popup window. Links that open a new tab work.
- While you search with `/`, the page can tell which of its text is highlighted.
- There are no counts (`5j`), marks, or visual mode.

## Development

```sh
direnv allow             # or: nix develop
bun install              # type checks and browser tests; the build needs none of it
bun run check            # types and lint
bun run test             # unit tests
bun run e2e              # tests in a real Brave with a throwaway profile
bun run bench:compare    # speed next to Vimium, Surfingkeys, and Vimium C
```

The browser tests look for Brave in `/Applications`. Set `BRAVE_PATH` if it is somewhere else.

## License

[MIT](LICENSE)
