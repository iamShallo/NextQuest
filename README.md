# NextQuest

**Finished a great game and don't know what to play next?**

Keep a record of what you've played, give each game a score, and let NextQuest
suggest something new based on your tastes and platforms.

## What you can do

- Build a library of completed games, complete with ratings and covers.
- Search your history or sort it by name, rating, or date added.
- Get five AI recommendations at a time, up to 15 in total.
- Check PC offers, save games for later, or mark a recommendation as played.

Your library and recommendations stay in your browser between visits. No
account needed.

## Run it locally

You'll need **Node.js 22 or later** and a Gemini API key.

```bash
git clone https://github.com/iamShallo/NextQuest.git
cd NextQuest
npm install
cp .env.example .env
```

Open `.env` and add your key:

```env
GEMINI_API_KEY=your_api_key
```

Then start the app:

```bash
npm run dev
```

Visit [localhost:5173](http://localhost:5173). Press `Ctrl+C` in the terminal
when you're done.

Keep `.env` private and never commit your API key. The server currently uses
`gemini-4-hydrogen`; the configured model must be available to your Gemini
project. If requests fail, check model access, your key and quota.

## How it works

1. Pick your platforms and add a game you've finished.
2. Give it a score. Add more games to give the recommendations more context.
3. Hit **Get 5 recommendations** for your first five picks.
4. Want more? Use **Get 5 more** below the list.

The ranking is saved automatically on this device. **New recommendations**
replaces it with a fresh set; adding more picks keeps the existing ones.

Title search checks Steam first and can use Gemini when Steam has no match.
AI matches should be checked before adding them. Covers come from Steam when
available. PC offers come from Steam and other digital stores via CheapShark;
prices can change, so check the final price before buying. Console games have
an online search link instead.

Recommendations saved before the switch to English keep their original text.
Generate new recommendations to get descriptions in English.

## Data and hosting

Your library, platform choices, saved games, and recommendations are stored in
this browser, not synced across devices. Clearing browser data can remove them.
Recommendations send your game titles, genres, ratings and selected platforms
to Gemini. Title searches and price or cover lookups also contact external
services. The API key stays on the server.

NextQuest needs its Node server for AI and store lookups. A static host such as
GitHub Pages alone cannot run the complete app.

## Production

```bash
npm run build
npm start
```

The server serves the built app at [localhost:3001](http://localhost:3001) by
default.
