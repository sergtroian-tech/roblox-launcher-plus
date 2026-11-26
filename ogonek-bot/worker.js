// Огонёк-бот для Telegram на Cloudflare Workers.
// Работает 24/7 без компьютера: Telegram сам присылает сообщения на адрес воркера.
//
// Нужно в настройках воркера:
//   BOT_TOKEN   — секрет, токен от @BotFather
//   DB          — привязка KV-хранилища (там хранятся серии огонька)
//   Cron        — "0 18 * * *" (напоминание в 20:00 по Киеву зимой)

const TZ = "Europe/Kyiv";
const HEARTS = ["💕", "💞", "💖", "💗", "💓", "🩷", "❤️‍🔥"];
const RANDOM_REPLIES = ["🔥", "Огонёчек", "Я тут 🔥", "💕", "Огонёк горит 🔥"];
const MILESTONES = [3, 7, 14, 30, 50, 100, 200, 365, 500, 1000];

const BTN_FIRE_WORD = "Огонёчек";
const BTN_FIRE = "🔥";
const BTN_STREAK = "📊 Моя серия";

const KEYBOARD = {
  keyboard: [[{ text: BTN_FIRE_WORD }, { text: BTN_FIRE }], [{ text: BTN_STREAK }]],
  resize_keyboard: true,
  is_persistent: true,
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/setup") {
      return setup(url.origin, env);
    }

    if (url.pathname === "/webhook" && request.method === "POST") {
      const secret = await webhookSecret(env.BOT_TOKEN);
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        const update = await request.json();
        await handleUpdate(update, env);
      } catch (e) {
        console.log("update error", e && e.stack ? e.stack : e);
      }
      // Всегда 200, иначе Telegram будет повторять одно и то же сообщение.
      return new Response("ok");
    }

    return new Response("Огонёк-бот работает 🔥", {
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },

  // Раз в день: напомнить тем, у кого огонёк погаснет, если сегодня не написать.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(remindAll(env));
  },
};

// ---------- Обработка сообщений ----------

async function handleUpdate(update, env) {
  const msg = update.message;
  if (!msg || !msg.chat || msg.chat.type !== "private" || !msg.from) return;

  const chatId = msg.chat.id;
  const text = (msg.text || "").trim();

  if (text.startsWith("/start")) {
    await touch(env, msg.from, chatId);
    await send(env, chatId,
      "Привет! Я Огонёк 🔥\n\n" +
      "Пиши мне каждый день, и наш огонёк не погаснет.\n" +
      "• «Огонёчек» — отвечу тем же\n" +
      "• 🔥 или стикер — пришлю сердечки\n" +
      "• «📊 Моя серия» — сколько дней подряд горит огонёк\n\n" +
      "Если забудешь написать, вечером напомню.",
      { reply_markup: KEYBOARD });
    return;
  }

  const { data, extended } = await touch(env, msg.from, chatId);

  if (text === BTN_STREAK || text.startsWith("/streak")) {
    await send(env, chatId, streakText(data), { reply_markup: KEYBOARD });
    return;
  }

  if (text.startsWith("/help")) {
    await send(env, chatId,
      "Пиши «Огонёчек», шли 🔥 или стикеры. Серия растёт, если писать каждый день.",
      { reply_markup: KEYBOARD });
    return;
  }

  let reply;
  if (msg.sticker) {
    reply = msg.sticker.emoji === "🔥" ? "💕💞" : pick(HEARTS);
  } else if (text && isOnlyFire(text)) {
    reply = "💕💞";
  } else if (text && isFireWord(text)) {
    reply = text; // «Огонёчек» → «Огонёчек», как в оригинале
  } else if (text) {
    reply = pick(RANDOM_REPLIES);
  } else {
    reply = pick(HEARTS); // фото, голосовое, видео и т.п.
  }
  await send(env, chatId, reply, { reply_markup: KEYBOARD });

  if (extended && MILESTONES.includes(data.streak)) {
    await send(env, chatId, `🎉 Огонёк горит уже ${data.streak} ${days(data.streak)} подряд! 🔥`);
  }
}

function isFireWord(text) {
  const t = text.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я]/g, "");
  return t.startsWith("огон") || t.startsWith("огнем") || t.startsWith("ogon") || t.startsWith("ognio");
}

function isOnlyFire(text) {
  return /^(?:🔥|\s)+$/u.test(text);
}

// ---------- Серия огонька ----------

// Отмечает, что пользователь написал сегодня. Пишет в KV не чаще раза в день.
async function touch(env, user, chatId) {
  const key = "user:" + user.id;
  const today = dayStr(new Date());
  const data = (await env.DB.get(key, "json")) || { streak: 0, best: 0, last: null };

  if (data.last === today) return { data, extended: false };

  data.streak = data.last === shiftDay(today, -1) ? data.streak + 1 : 1;
  data.best = Math.max(data.best || 0, data.streak);
  data.last = today;
  data.chat = chatId;
  data.name = user.first_name || "";
  await save(env, key, data);
  return { data, extended: data.streak > 1 };
}

async function save(env, key, data) {
  // В metadata дублируем дату, чтобы напоминалка читала всё одним list() без лишних get().
  await env.DB.put(key, JSON.stringify(data), {
    metadata: { last: data.last, chat: data.chat, streak: data.streak, reminded: data.reminded || null },
  });
}

function streakText(d) {
  const today = dayStr(new Date());
  const alive = d.last === today || d.last === shiftDay(today, -1);
  const cur = alive ? d.streak : 0;
  return (
    `🔥 Серия: ${cur} ${days(cur)} подряд\n` +
    `🏆 Рекорд: ${d.best || cur} ${days(d.best || cur)}\n` +
    (d.last === today ? "Сегодня огонёк уже зажжён ✅" : "Напиши что-нибудь, чтобы зажечь огонёк сегодня!")
  );
}

async function remindAll(env) {
  const today = dayStr(new Date());
  const yesterday = shiftDay(today, -1);
  let cursor;
  do {
    const page = await env.DB.list({ prefix: "user:", cursor });
    for (const k of page.keys) {
      const m = k.metadata;
      if (!m || m.last !== yesterday || m.reminded === today || !m.chat) continue;
      const res = await send(env, m.chat,
        `Огонёк погаснет! 😢 Серия ${m.streak} ${days(m.streak)} — напиши мне сегодня 🔥`,
        { reply_markup: KEYBOARD });
      const data = (await env.DB.get(k.name, "json")) || {};
      if (res && res.ok) {
        data.reminded = today;
        await save(env, k.name, data);
      } else if (res && res.error_code === 403) {
        await env.DB.delete(k.name); // пользователь заблокировал бота
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

// ---------- Telegram API ----------

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json().catch(() => null);
}

function send(env, chatId, text, extra = {}) {
  return tg(env, "sendMessage", { chat_id: chatId, text, ...extra });
}

async function setup(origin, env) {
  if (!env.BOT_TOKEN) return new Response("Не задан секрет BOT_TOKEN", { status: 500 });
  if (!env.DB) return new Response("Не привязано KV-хранилище DB", { status: 500 });
  const hook = await tg(env, "setWebhook", {
    url: origin + "/webhook",
    secret_token: await webhookSecret(env.BOT_TOKEN),
    allowed_updates: ["message"],
    drop_pending_updates: true,
  });
  await tg(env, "setMyCommands", {
    commands: [
      { command: "start", description: "Начать" },
      { command: "streak", description: "Моя серия огонька" },
      { command: "help", description: "Помощь" },
    ],
  });
  const ok = hook && hook.ok;
  return new Response(
    ok ? "Готово! Бот подключён 🔥 Напиши ему в Telegram /start" : "Ошибка: " + JSON.stringify(hook),
    { status: ok ? 200 : 500, headers: { "content-type": "text/plain; charset=utf-8" } },
  );
}

// Секрет для проверки, что запрос пришёл именно от Telegram (выводится из токена).
async function webhookSecret(token) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("ogonek:" + (token || "")));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

// ---------- Мелочи ----------

function dayStr(date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function shiftDay(day, n) {
  const t = new Date(day + "T12:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

function days(n) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return "день";
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return "дня";
  return "дней";
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
