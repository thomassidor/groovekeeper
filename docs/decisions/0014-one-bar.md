# 14. One bar at the top of the window

2027-01-01. After the menu row was hidden (decision 13) the window still had two bars: the system's title bar and the app's own. The owner asked for one. This is how it was built, and what it cost.

## What was chosen

- **The window has no title bar of the system's.** Its own top bar, and the bar of every page, is what the window is moved by (a drag region); a double-click on it makes the window large, as on a title bar. What is pressed or pointed at in the bar is not part of the handle.
- **The system's own buttons** (minimise, maximise, close) stand in the bar's corner, drawn by the system in the bar's colours: Electron's `titleBarStyle: 'hidden'` with `titleBarOverlay`. On Windows and Linux they are on the right, on a Mac its three are on the left. Buttons of our own were weighed and left: they would have to be built three times, and would lose what the system's do by themselves (the snap layouts of Windows 11, the Mac's full-screen choices).
- **How much room they take is asked, not assumed.** The page reads it from the system (`navigator.windowControlsOverlay`) and the bars keep clear by that much (`follow-system-buttons.ts`). The window's width in that sum is the main process's, since a test can give the page a size the screen has no room for.
- **The bar gives way where it is too narrow.** At 1280 pixels the top bar had 36 to spare and the buttons need 138. The bar measures itself and leaves out, in this order: the tempo and key, with a little of the air between its parts; then the words under the four stages, whose signs stay. Nothing in it is pressed together or goes on to a second line. From about 1400 pixels everything is there, and where the screen has the room the window opens 1424 wide.
- **The menu opens under the app's name.** The row of menus went with the title bar, so the mark and project name in the top bar are a button that opens the same menu (open or import, import report, export, settings, quit). Its keys are as before. On a Mac the menu is also where a Mac has it, at the top of the screen. In decision 13 that button went to the page where a project is opened; that is now the menu's first line.

## What it costs

- At the smallest window the tempo and key are not shown in the bar. They do not change while one works, and are there as soon as the window is wider.
- A part of the bar that is a handle shows no hint when pointed at and takes no click. The numbers with a hint of their own (loudness, peak) are kept out of the handle for that reason.
- The pictures the tests keep are of the page, and the system's buttons are not the page's: in them the bar's corner is empty. That the corner is left free, and how wide, is tested by the numbers.

## Not tried

A Mac and Linux. The code takes what those systems say about their buttons, and the tests there check the same things, but nobody has looked at it there yet.
