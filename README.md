# NextQuest

Your gaming history can do more than collect dust. NextQuest keeps track of the
games you have finished, learns from your ratings, and builds a short list of
games that could be a good fit for what you play.

## Get started

You will need Node.js 22 or later. From the project folder, install the
dependencies:

```bash
npm install
```

Create a local environment file if you do not already have one:

```bash
cp .env.example .env
```

Add your Gemini API key to `.env`:

```env
GEMINI_API_KEY=your_api_key
```

Keep this key in `.env`; do not add it to the frontend or commit the file.
Then start NextQuest:

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). To stop the app, press
`Ctrl+C` in the terminal.

## Your next pick

1. Choose the platforms you play on.
2. Search for a finished game by title. NextQuest checks Steam first and uses
   Gemini to find likely matches when Steam has no result; review AI matches
   before adding them. Steam cover thumbnails are saved with the game when
   available.
3. Rate the game you have finished.
4. Select **Generate 5 recommendations** to get the first ranked batch.
5. Select **Recommend 5 more** below the list to add another batch, up to 15
   recommendations total.
6. Save promising picks for later and check the available PC offers.

Recommendations are grouped into **Super consigliato**, **Consigliato**, and
**Da valutare** tiers. Covers are looked up through the Steam Store. PC price
offers come from Steam and other digital stores via CheapShark; prices can
change, so check the final amount before buying. For console games, use the
online search link.

## Your data and privacy

Your library, ratings, platform choices, saved games, and recommendation
ranking are stored in your browser on this device. New batches are appended to
the saved ranking, which remains available when you reopen the site. Data is
not synced to other devices.
The Gemini key stays on the local server rather than in browser code.

The app needs its Node server for Gemini and store lookups, so GitHub Pages by
itself cannot host the complete application.

## Production build

To create and run a production build:

```bash
npm run build
npm start
```
