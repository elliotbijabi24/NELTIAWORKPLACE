# NELTIA Workplace

Online class attendance with real accounts, a live teacher dashboard, waiting room, chat and screen sharing.
Node.js server (Express + WebSocket). No database to set up.

## Run it on your computer
    npm install
    npm start        # then open http://localhost:3000

## Put it online with GitHub + Render (free)
GitHub Pages can't run a server, so GitHub stores the code and Render runs it.
1. Create a GitHub repository and upload every file in this folder (index.html, client.js, server.js, package.json, render.yaml, README.md).
2. Go to render.com, sign in with GitHub, tap New > Web Service, pick the repository.
3. Build command `npm install`, start command `npm start`, then Create. Render gives you a public https:// link.
   (Or choose New > Blueprint and it reads render.yaml for you.)

The camera only works on https, which Render provides.

## Keeping accounts between restarts
Accounts and classes are saved to the `data/` folder (set another place with the DATA_DIR variable).
Render's free plan wipes the disk on every restart or redeploy, which deletes accounts. To keep them,
add a Render Disk (paid) mounted at /var/data and set DATA_DIR=/var/data, or host on a service with a volume.

## Settings (environment variables)
- PORT: set by the host automatically
- SESSION_SECRET: long random text that signs login cookies (render.yaml generates one)
- DATA_DIR: where accounts and classes are saved
- TURN_URL, TURN_USER, TURN_PASS (optional): a TURN relay so the host's voice and screen reach attendants on strict school, office or mobile networks. Without it only free Google STUN is used.

## What the server enforces
- Passwords are hashed (scrypt). Login and signup are rate limited.
- Anyone can create a class, with or without an account (guests host too). Only a class's host can change it.
- Class passwords and invite links are checked on the server; the hashes are never sent to students.
- Students in a waiting room can't see chat or the screen share until admitted.
- Students can only write their own attendance row. The chat teacher flag can't be faked.

## Accounts, meetings and breaks
- Every account is a hybrid (Host and Attendant). After sign up or log in, the home screen asks whether to host a meeting or join one as an attendant. Sign out is in ☰ Settings and returns to the first home page.
- An account can be in only one meeting at a time (checked on the server, so a second tab or device is refused). It can host one meeting and attend a different one, never both roles in the same meeting.
- Attendants have Take a break and End break. Ending early keeps the unused break time.

## Known limits
- Screen share uses Google STUN only. Strict school or office networks may need a TURN server.
- Attendance detection runs in the student's browser, so a determined student can tamper with it.
- Live data (who is in the room, chat) is in memory and resets on restart. Run one instance only.

## Look and feel
Buttons and input fields use a Liquid Glass style (clear in light mode, dark-tinted in dark mode); the rest of the page keeps its flat look. Attendants get a confirmation pop-up before leaving a class (Leave, Back, End class, and the waiting room / lobby Back buttons).

The welcome, log in and role screens use a soft glass look: a corner ribbon on each card, pill-shaped fields, a sun/moon switch in the header and a light-mode background with swooshes, dots and a graduation cap. Dark mode keeps its black, grey and white colours.

On desktop the first screen is split like Zoom's: a left panel (headline, a live-class preview with attendance tiles, and four feature highlights) and the sign-in card on the right. On phones the sign-in card comes first and the panel follows below it.
