# My Subtitle Overlay (Firefox extension, stage 2)

[한국어](README.md) | English

Shows SMI and SRT subtitle files from your own computer on top of web video.

The panel is available in English and Korean.

## Absolute rules

For personal use only. It never extracts video or a site's subtitles. It only displays your own subtitle files alongside the video.

- From `<video>`, it reads only the playback time and state, and the on-screen size and position.
- Its only extension permission is `storage`, used to remember the chosen panel language on this computer. It has no code that makes network requests.
- No capture, recording, or `textTracks` reading code is added.

## Installation (temporary load)

1. Enter `about:debugging#/runtime/this-firefox` in the Firefox address bar.
2. Click "Load Temporary Add-on…" and select `extension/manifest.json`.
3. **Reload any video tabs that were already open.**
4. Choose "My Subtitle Overlay" from the toolbar's extensions menu (puzzle icon). Pinning it is convenient.

A temporary add-on is removed when Firefox restarts, so repeat steps 1–3.

## Usage

Choose the language (한국어/English) at the top of the panel. It follows the browser language at first, and your choice is remembered.
The name and description in Firefox's add-on list follow the browser language, not the panel setting.

Open subtitle files from the panel (you can select several), or drag and drop them onto the page while the panel is open.

- **Display:** turn subtitles on and off with the checkboxes in the list, up to 3 at once. `▲▼` changes the stacking order and `✕` closes a file.
- **Settings:** click a subtitle's name in the list to change its sync, position, size, color, outline, background, and encoding.
- **Sync:** `+` makes subtitles appear later and `−` earlier. `0` resets.
- **Position:** drag a subtitle with the mouse, or move it with `Alt(Option)+Shift+Arrow keys`. You can also choose top or bottom.
- **Languages:** SMI and SRT files containing several languages are listed per language. SRT languages are told apart by script
  (Hangul, Latin, Han, kana, and so on), so languages sharing a script, such as English and French, cannot be separated.

The bottom of the panel shows the video time and the next cue time of the selected subtitle. Check there first if no subtitle appears.
A file with `Multi` or `Forced` in its name, or with very few lines, may contain only the foreign-language dialogue.

## Not yet available (next stages)

Aligning to a line of dialogue, two-point correction, saved subtitle settings (apart from the panel language, everything starts over when the page is reloaded), and sync shortcuts.
Subtitles do not appear in the Picture-in-Picture window. If the panel is in the way in fullscreen, close it with `✕`.

## Verification

    node --test test/*.test.js        # parser, messages
    node test/e2e.js                  # runs the installed Firefox headless

Not covered by the automated checks, so verify by hand:

- [ ] The toolbar button opens the panel
- [ ] With two subtitles on, they show in fullscreen without overlapping
- [ ] Dragging a subtitle does not play or pause the video
- [ ] Subtitles match the video on YouTube
- [ ] Subtitles and the panel show in fullscreen (YouTube and other sites you use)
- [ ] Subtitles are hidden during YouTube ads

## Never commit subtitle files

Subtitle and video files are copyrighted works and must not be committed. After cloning, enable the blocking hooks once:

    git config core.hooksPath .githooks

## License

[MIT](LICENSE)
