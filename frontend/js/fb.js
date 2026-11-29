// Firestore, read-only, straight from the browser.
//
// This is the realtime half of the game: the leaderboard, the crew log mirror and
// the reactor gauge are all live listeners, not polling. Security rules allow public
// reads on exactly these three collections and deny every client write -- every write
// in this game goes through the backend instead.

const SDK = 'https://www.gstatic.com/firebasejs/12.18.0';

let db = null;
let firestore = null;

export async function init(config) {
  if (!config || !config.apiKey || !config.projectId) return false;
  try {
    const [{ initializeApp }, fs] = await Promise.all([
      import(`${SDK}/firebase-app.js`),
      import(`${SDK}/firebase-firestore.js`),
    ]);
    firestore = fs;
    db = fs.getFirestore(initializeApp(config));
    return true;
  } catch (err) {
    console.warn('Firestore web SDK unavailable:', err.message);
    return false;
  }
}

export const ready = () => db !== null;

/** Live listener. Returns an unsubscribe function (a no-op if the SDK is absent). */
export function listen(collection, { orderField, direction = 'desc', max = 20 } = {}, cb) {
  if (!db) return () => {};
  const parts = [firestore.collection(db, collection)];
  if (orderField) parts.push(firestore.orderBy(orderField, direction));
  parts.push(firestore.limit(max));
  const q = firestore.query(...parts);
  return firestore.onSnapshot(
    q,
    (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => console.warn(`listener on ${collection} failed:`, err.message),
  );
}
