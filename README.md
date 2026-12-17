# NextQuest

NextQuest usa i giochi che hai completato e i tuoi voti per consigliarti la prossima avventura, con offerte aggiornate per PC.

## Avvio rapido

Requisiti: Node.js 22 o superiore.

```bash
npm install
cp .env.example .env
```

Inserisci la tua chiave Gemini nel file `.env`:

```env
GEMINI_API_KEY=la_tua_chiave
```

Avvia l'applicazione:

```bash
npm run dev
```

Apri [http://localhost:5173](http://localhost:5173). Per fermare il server, premi `Ctrl+C` nel terminale.

## Come si usa

1. Seleziona le piattaforme su cui giochi.
2. Cerca e aggiungi i giochi che hai completato. NextQuest cerca prima su Steam; se non trova risultati, può proporre corrispondenze generate dall'AI da verificare.
3. Dai un voto ai giochi aggiunti.
4. Genera cinque consigli personalizzati; puoi aggiungere altri gruppi fino a un massimo di 15.
5. Salva i giochi che ti interessano e consulta le offerte disponibili.

I consigli sono organizzati per livello di affinità. Le copertine provengono da Steam; le offerte PC arrivano da Steam e da altri negozi digitali. Prezzi e disponibilità possono cambiare: controllali prima dell'acquisto. Per i giochi console puoi effettuare una ricerca online.

## Dati e privacy

La cronologia, i voti, le piattaforme selezionate, i giochi salvati e i consigli vengono memorizzati nel browser sul dispositivo in uso e non sono sincronizzati con altri dispositivi. La chiave Gemini resta sul server locale e non viene inclusa nel codice del browser.

Non condividere né aggiungere al repository il file `.env`. L'applicazione richiede il server Node.js per i consigli AI e le ricerche nei negozi: GitHub Pages da solo non è sufficiente per ospitarla.

## Build di produzione

```bash
npm run build
npm start
```
