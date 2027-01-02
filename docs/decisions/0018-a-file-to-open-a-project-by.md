# 18. A file to open a project by, and a shortcut to the app

**Date:** 2027-01-02 · **Status:** in effect

## What was asked

The owner: "I want a desktop shortcut for the app and file association for the project files so I can open a project by just doubleclicking a file".

## What stood in the way

A project is a folder: `project.json`, the command log, the audio, the runs. A system opens *files* with an app, by their ending. Nothing in the folder has an ending of the app's own, and `project.json` can't be the one: every `.json` file on the computer would then open in Groovekeeper.

## What was built

- **The app leaves one small file in a project's folder**, named after the project, ending in `.groovekeeper`. It is written when a project is made or opened, if none is there. It holds one line of plain words and nothing of the project: it says which folder to open by lying in it. Copied or moved with the folder, it still opens that folder. A folder that can't be written to gets none, and is opened from inside the app as before.
- **The project format is not changed.** The engine does not read the file, write it or know of it, and a project without one is whole. It is the app's, like the list of recent projects. (Mine to choose, and the owner's to change: had the file needed to be part of the format, it would have been asked first.)
- **The app takes a project as a word it is started with**: the file, or the folder. A copy that is already running is handed the word by the second start, and opens that project. While the AI is at work on the open project, or an import or export runs, the other project is not opened and the window says why: opening it would cut that work off.
- **Straight to the project** (2027-01-02, the owner on first use: the start page showed before the project, "a bit confusing"). The window came up on the page a song is started from, and the project followed once the engine was there. Now an app that is started on a project, or handed one while it is on that page, shows a page that says only "Opening" and the project's name until the project is there. If it does not open, the start page comes back with what went wrong.
- **On a Mac** the system hands a double-clicked file over in its own way (`open-file`); that is taken too, but has not been tried on a Mac.
- **The installer** registers the ending for the user and puts a shortcut on the desktop (electron-builder's `fileAssociations`, NSIS per user). Not tried yet: no installer has been made since.
- **A copy that runs from the source folder on Windows**: `node scripts/register-windows.mjs` makes the desktop shortcut and registers the ending under `HKEY_CURRENT_USER\Software\Classes`, for that user only and without an administrator. `--remove` takes both away.

## Known limits

- A project that was never opened in this version has no file yet: open it once from the welcome page.
- Renaming a project does not rename its file.
- Two copies of the source folder can't both be the one that opens `.groovekeeper` files: the one registered last is.
