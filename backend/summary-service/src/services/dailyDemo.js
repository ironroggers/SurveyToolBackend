// DEMO DATA for GET /api/v1/summary/daily, used to see the response in the viewer.
// For circle=Kerala the endpoint returns this instead of the real data (see daily.service.js).
// Remove this file and its use in daily.service.js to go back to real Kerala data.
//
// About 150 entries over 8 districts and 25 blocks, in the UGMagnetics getJobs format.
// The same day always gives the same entries (seeded by the date); each one shows once
// its time (07:00–20:00 IST) has passed, so the list grows through the day.

const DISTRICTS = {
  Thiruvananthapuram: ["Nemom", "Athiyannur", "Perumkadavila", "Vamanapuram"],
  Kollam: ["Chittumala", "Anchal", "Kottarakkara"],
  Pathanamthitta: ["Konni", "Ranni", "Pandalam"],
  Alappuzha: ["Haripad", "Champakulam", "Kanjikuzhy"],
  Kottayam: ["Pampady", "Vaikom", "Uzhavoor"],
  Idukki: ["Adimali", "Nedumkandam"],
  Ernakulam: ["Koovappady", "Muvattupuzha", "Vypin"],
  Thrissur: ["Chalakudy", "Mathilakam", "Wadakkanchery", "Puzhakkal"],
};

const USERS = [
  "Demo FE Anil", "Demo FE Bindu", "Demo FE Christy", "Demo FE Deepak", "Demo FE Elias",
  "Demo FE Fathima", "Demo FE Gopan", "Demo FE Haris", "Demo FE Indu", "Demo FE Jijo",
  "Demo FE Kiran", "Demo FE Lekha", "Demo FE Manoj", "Demo FE Nisha", "Demo FE Pradeep",
  "Demo FE Reshma", "Demo FE Sajan", "Demo FE Tessy",
];

const ENTRIES = 150;
const FIRST_MINUTE = 7 * 60; // 07:00 IST
const LAST_MINUTE = 20 * 60; // 20:00 IST

// Small seeded random number generator (mulberry32), so a day's data stays the same
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hex = (rand, length) => Array.from({ length }, () => Math.floor(rand() * 16).toString(16)).join("");
const pad = (n) => String(n).padStart(2, "0");

// date: today's IST date (YYYY-MM-DD); nowMinute: minutes since IST midnight
export function demoDailyResults(circleName, date, nowMinute) {
  const rand = seeded(Number(date.replace(/-/g, "")));
  const blocks = Object.entries(DISTRICTS).flatMap(([district, names]) => names.map((block) => ({ district, block })));
  // Each user works in one block (two blocks for the first few), with a stable id
  const users = USERS.map((name) => ({ name, id: hex(rand, 24) }));
  const usersOf = new Map(blocks.map((b, i) => [b.block, [users[i % users.length], users[(i + 7) % users.length]]]));

  const entries = [];
  for (let i = 0; i < ENTRIES; i += 1) {
    const { district, block } = blocks[Math.floor(rand() * blocks.length)];
    const pair = usersOf.get(block);
    const user = pair[rand() < 0.7 ? 0 : 1];
    const minute = FIRST_MINUTE + Math.floor(rand() * (LAST_MINUTE - FIRST_MINUTE));
    const second = Math.floor(rand() * 60);
    // Drawn before the time check, so entries keep their ids as the day goes on
    const id = hex(rand, 24);
    if (minute > nowMinute) continue;
    entries.push({
      id,
      url: null,
      userId: user.id,
      userName: user.name,
      machinedId: null,
      state: circleName,
      district,
      block,
      lastDepthCapturedAt: `${date} ${pad(Math.floor(minute / 60))}:${pad(minute % 60)}:${pad(second)}`,
    });
  }

  // district → block → user_urls, sorted like the real response
  const districts = new Map();
  for (const entry of entries) {
    if (!districts.has(entry.district)) districts.set(entry.district, new Map());
    const byBlock = districts.get(entry.district);
    if (!byBlock.has(entry.block)) byBlock.set(entry.block, []);
    byBlock.get(entry.block).push(entry);
  }
  const circles = districts.size
    ? [
        {
          circle_name: circleName,
          districts: [...districts]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([district_name, byBlock]) => ({
              district_name,
              blocks: [...byBlock]
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([block_name, user_urls]) => ({
                  block_name,
                  user_urls: user_urls.sort((a, b) => b.lastDepthCapturedAt.localeCompare(a.lastDepthCapturedAt)),
                })),
            })),
        },
      ]
    : [];
  return { date, circles };
}
