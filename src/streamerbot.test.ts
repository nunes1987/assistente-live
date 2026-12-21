import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractStreamStart,
  listenActionMatches,
  normalize,
  normalizeAlert,
  nextStatus,
  similarActionNames,
} from "./streamerbot.ts";

// Shapes follow the payload types documented for the Streamer.bot WebSocket events.
// Twitch matches TwitchChatMessage in @streamerbot/client index.d.ts;
// YouTube and Kick follow the schema published in docs.streamer.bot (typed as `any` in the package).

const twitchPayload = {
  message: {
    internal: false,
    msgId: "msg-1",
    userId: "1001",
    username: "viewer",
    role: 1,
    subscriber: false,
    displayName: "Viewer",
    color: "#000000",
    channel: "canal",
    message: "!mascote oi",
    isHighlighted: false,
    isMe: false,
    isCustomReward: false,
    isAnonymous: false,
    isReply: false,
    bits: 0,
    firstMessage: false,
    hasBits: false,
    emotes: [],
    cheerEmotes: [],
    badges: [],
    monthsSubscribed: 0,
    isTest: false,
  },
};

test("normalize Twitch.ChatMessage payload", () => {
  assert.deepEqual(normalize("Twitch", twitchPayload), {
    platform: "twitch",
    userId: "1001",
    user: "Viewer",
    login: "viewer",
    text: "!mascote oi",
    isMod: false,
    isBroadcaster: false,
  });
});

test("normalize Twitch.ChatMessage v1.0.7 payload (data.user + data.text)", () => {
  const v1Payload = {
    user: {
      role: 1,
      id: "873840483",
      login: "viewerlogin",
      name: "ViewerName",
      type: "twitch",
    },
    text: "!mascote salve",
    isReply: false,
    isTest: false,
  };
  assert.deepEqual(normalize("Twitch", v1Payload), {
    platform: "twitch",
    userId: "873840483",
    user: "ViewerName",
    login: "viewerlogin",
    text: "!mascote salve",
    isMod: false,
    isBroadcaster: false,
  });
  const modPayload = { ...v1Payload, user: { ...v1Payload.user, role: 3 } };
  const broadcasterPayload = { ...v1Payload, user: { ...v1Payload.user, role: 4 } };
  assert.equal(normalize("Twitch", modPayload)?.isMod, true);
  assert.equal(normalize("Twitch", broadcasterPayload)?.isBroadcaster, true);
});

test("normalize Twitch carries the login from message.username and omits it when absent", () => {
  const withLogin = normalize("Twitch", twitchPayload);
  assert.equal(withLogin?.login, "viewer");
  const withoutLogin = normalize("Twitch", { message: { ...twitchPayload.message, username: "" } });
  assert.equal(withoutLogin?.login, undefined);
  assert.equal("login" in (withoutLogin ?? {}), false);
  const yt = normalize("YouTube", youtubePayload);
  assert.equal("login" in (yt ?? {}), false);
});

test("normalize Twitch moderator and broadcaster roles", () => {
  const modPayload = { message: { ...twitchPayload.message, role: 3 } };
  const broadcasterPayload = { message: { ...twitchPayload.message, role: 4 } };
  const mod = normalize("Twitch", modPayload);
  const broadcaster = normalize("Twitch", broadcasterPayload);
  assert.equal(mod?.isMod, true);
  assert.equal(mod?.isBroadcaster, false);
  assert.equal(broadcaster?.isBroadcaster, true);
  assert.equal(broadcaster?.isMod, false);
});

const youtubePayload = {
  message: "!mascote oi",
  meta: { internal: false, FirstMessage: false, FirstMessageTimestamp: null, ReturningChatter: false },
  emotes: [],
  parts: [],
  user: {
    id: "UC-fake-1",
    login: "viewer-yt",
    name: "Viewer YT",
    type: "viewer",
    url: null,
    profileImageUrl: null,
    isOwner: false,
    isModerator: false,
    isSponsor: false,
    isVerified: false,
  },
  eventId: "evt-1",
  publishedAt: "2026-01-01T00:00:00Z",
  broadcast: null,
  isTest: false,
};

test("normalize YouTube.Message payload", () => {
  assert.deepEqual(normalize("YouTube", youtubePayload), {
    platform: "youtube",
    userId: "UC-fake-1",
    user: "Viewer YT",
    text: "!mascote oi",
    isMod: false,
    isBroadcaster: false,
  });
});

test("normalize YouTube owner and moderator flags", () => {
  const owner = normalize("YouTube", { ...youtubePayload, user: { ...youtubePayload.user, isOwner: true } });
  const mod = normalize("YouTube", { ...youtubePayload, user: { ...youtubePayload.user, isModerator: true } });
  assert.equal(owner?.isBroadcaster, true);
  assert.equal(mod?.isMod, true);
});

const kickPayload = {
  isAnonymous: false,
  user: {
    id: "kick-fake-1",
    login: "viewer-kick",
    name: "Viewer Kick",
    type: "user",
    profilePicture: null,
    role: 1,
    isSubscribed: false,
    badges: [],
    color: null,
    monthsSubscribed: 0,
    isVerified: null,
  },
  messageId: "kick-msg-1",
  parts: null,
  text: "!mascote oi",
  isReply: false,
  reply: null,
  FirstMessage: false,
  FirstMessageTimestamp: null,
  ReturningChatter: false,
  isInternal: false,
  isTest: false,
};

test("normalize Kick.ChatMessage payload", () => {
  assert.deepEqual(normalize("Kick", kickPayload), {
    platform: "kick",
    userId: "kick-fake-1",
    user: "Viewer Kick",
    text: "!mascote oi",
    isMod: false,
    isBroadcaster: false,
  });
});

test("normalize returns null when text is missing", () => {
  assert.equal(normalize("Twitch", { message: { ...twitchPayload.message, message: undefined } }), null);
  assert.equal(normalize("YouTube", { ...youtubePayload, message: null }), null);
  assert.equal(normalize("Kick", { ...kickPayload, text: null }), null);
});

test("normalize returns null for unknown source or empty payload", () => {
  assert.equal(normalize("Trovo", twitchPayload), null);
  assert.equal(normalize("Twitch", null), null);
  assert.equal(normalize("Twitch", {}), null);
});

test("listenActionMatches requires an exact action name, so reply actions never trigger listening", () => {
  assert.equal(listenActionMatches("Mascote: Ouvir", "Mascote: Ouvir"), true);
  assert.equal(listenActionMatches("mascote: ouvir", "Mascote: Ouvir"), false);
  assert.equal(listenActionMatches("Mascote: Ouvir 2", "Mascote: Ouvir"), false);
  assert.equal(listenActionMatches("Mascote: Clipe", "Mascote: Ouvir"), false);
  assert.equal(listenActionMatches("Mascote: Ouvir", "Mascote: Ouvir "), false);
  assert.equal(listenActionMatches(undefined, "Mascote: Ouvir"), false);
  assert.equal(listenActionMatches({}, "Mascote: Ouvir"), false);
  assert.equal(listenActionMatches("Mascote: Ouvir", ""), false);
});

test("similarActionNames aponta nomes parecidos (caixa e sufixo Copy) mas não nomes exatos", () => {
  const esperadas = ["Mascote: Responder Twitch", "Mascote: Responder YouTube", "Mascote: Responder Kick"];
  assert.deepEqual(similarActionNames(esperadas, [...esperadas, "Outra Ação"]), []);
  assert.deepEqual(
    similarActionNames(esperadas, [
      "Mascote: Responder Twitch",
      "Mascote: Responder Twitch (Copy)",
      "Mascote: Responder Youtube",
      "Mascote: Responder Kick (Copy 2)",
      "Mascote: Responder Kick (copy 3)",
    ]),
    [
      { expected: "Mascote: Responder Twitch", found: "Mascote: Responder Twitch (Copy)" },
      { expected: "Mascote: Responder YouTube", found: "Mascote: Responder Youtube" },
      { expected: "Mascote: Responder Kick", found: "Mascote: Responder Kick (Copy 2)" },
      { expected: "Mascote: Responder Kick", found: "Mascote: Responder Kick (copy 3)" },
    ],
  );
  assert.deepEqual(
    similarActionNames(esperadas, ["Mascote: Responder Twitch (Copy 10)", "Mascote: Responder Twitch 2", "Mascote: Responder"]),
    [{ expected: "Mascote: Responder Twitch", found: "Mascote: Responder Twitch (Copy 10)" }],
  );
  assert.deepEqual(similarActionNames(esperadas, ["Mascote: Responder Twitch (Copy)", "Mascote: Responder Twitch (Copy)"]), [
    { expected: "Mascote: Responder Twitch", found: "Mascote: Responder Twitch (Copy)" },
  ]);
});

test("extractStreamStart reads Twitch startedAt and YouTube broadcast.actualStartTime", () => {
  assert.equal(
    extractStreamStart("Twitch", { data: { startedAt: "2026-12-19T11:00:00Z" } }),
    "2026-12-19T11:00:00Z",
  );
  assert.equal(extractStreamStart("Twitch", { data: { startedAt: 1766142000000 } }), 1766142000000);
  assert.equal(extractStreamStart("Twitch", { data: { startedAt: "" } }), null);
  assert.equal(extractStreamStart("Twitch", { data: {} }), null);
  assert.equal(
    extractStreamStart("YouTube", { data: { broadcast: { actualStartTime: "2026-12-19T12:00:00Z" } } }),
    "2026-12-19T12:00:00Z",
  );
  assert.equal(extractStreamStart("YouTube", { data: { broadcast: null } }), null);
  assert.equal(extractStreamStart("YouTube", { data: { broadcast: { actualStartTime: 5 } } }), null);
  assert.equal(extractStreamStart("Kick", { data: { startedAt: "2026-12-19T11:00:00Z" } }), null);
  assert.equal(extractStreamStart("Twitch", null), null);
  assert.equal(extractStreamStart("Twitch", {}), null);
});

test("nextStatus follows connecting/connected/disconnected transitions", () => {
  assert.equal(nextStatus("connecting", "connect"), "connected");
  assert.equal(nextStatus("connecting", "error"), "connecting");
  assert.equal(nextStatus("connected", "disconnect"), "disconnected");
  assert.equal(nextStatus("disconnected", "disconnect"), "disconnected");
  assert.equal(nextStatus("disconnected", "error"), "disconnected");
  assert.equal(nextStatus("disconnected", "connect"), "connected");
  assert.equal(nextStatus("connected", "error"), "connected");
});

const alertLogs = () => {
  const lines: string[] = [];
  return { lines, log: (line: string) => lines.push(line) };
};

test("normalizeAlert maps typed Twitch payloads for follow, sub, resub, giftsub, cheer and raid", () => {
  assert.deepEqual(
    normalizeAlert("Twitch.Follow", {
      data: { user_id: "1", user_login: "ana", user_name: "Ana", followed_at: "2026-01-01T00:00:00Z" },
    }),
    { platform: "twitch", kind: "follow", user: "Ana" },
  );
  assert.deepEqual(
    normalizeAlert("Twitch.Sub", {
      data: { subTier: 1, emotes: [], badges: [], message: "oi!", userId: "2", userName: "bia", displayName: "Bia", role: 1, isTest: false },
    }),
    { platform: "twitch", kind: "sub", user: "Bia", message: "oi!" },
  );
  assert.deepEqual(
    normalizeAlert("Twitch.ReSub", {
      data: {
        cumulativeMonths: 6,
        shareStreak: false,
        streakMonths: 6,
        subTier: 1,
        emotes: [],
        badges: [],
        message: "sexto mês",
        userId: "3",
        userName: "cida",
        displayName: "Cida",
        role: 1,
        isTest: false,
      },
    }),
    { platform: "twitch", kind: "resub", user: "Cida", amount: 6, message: "sexto mês" },
  );
  assert.deepEqual(
    normalizeAlert("Twitch.Cheer", {
      data: {
        internal: false,
        msgId: "m1",
        userId: "4",
        username: "duda",
        role: 1,
        subscriber: false,
        displayName: "Duda",
        channel: "canal",
        message: "vai!",
        isHighlighted: false,
        isMe: false,
        isCustomReward: false,
        isAnonymous: false,
        isReply: false,
        bits: 150,
        firstMessage: false,
        hasBits: true,
        emotes: [],
        cheerEmotes: [],
        badges: [],
        monthsSubscribed: 0,
        isTest: false,
      },
    }),
    { platform: "twitch", kind: "bits", user: "Duda", amount: 150, message: "vai!" },
  );
  assert.deepEqual(
    normalizeAlert("Twitch.Raid", {
      data: {
        from_broadcaster_user_id: "9",
        from_broadcaster_user_login: "edu",
        from_broadcaster_user_name: "Edu",
        to_broadcaster_user_id: "10",
        to_broadcaster_user_login: "canal",
        to_broadcaster_user_name: "Canal",
        viewers: 42,
      },
    }),
    { platform: "twitch", kind: "raid", user: "Edu", amount: 42 },
  );
});

test("normalizeAlert Twitch.GiftSub uses alguém when anonymous and ignores sub bomb children", () => {
  const base = {
    totalSubsGifted: 1,
    cumulativeMonths: 0,
    monthsGifted: 1,
    fromSubBomb: false,
    subBombCount: 0,
    recipientUserId: "r1",
    recipientUsername: "rec",
    recipientDisplayName: "Rec",
    subTier: 1,
    emotes: [],
    badges: [],
    userId: "5",
    userName: "fabio",
    displayName: "Fábio",
    role: 1,
    isTest: false,
  };
  assert.deepEqual(
    normalizeAlert("Twitch.GiftSub", { data: { ...base, isAnonymous: false } }),
    { platform: "twitch", kind: "giftsub", user: "Fábio", amount: 1 },
  );
  assert.deepEqual(
    normalizeAlert("Twitch.GiftSub", { data: { ...base, isAnonymous: true } }),
    { platform: "twitch", kind: "giftsub", user: "alguém", amount: 1 },
  );
  assert.equal(normalizeAlert("Twitch.GiftSub", { data: { ...base, fromSubBomb: true } }), null);
  assert.deepEqual(
    normalizeAlert("Twitch.Cheer", {
      data: { displayName: "Duda", isAnonymous: true, bits: 50, message: "" },
    }),
    { platform: "twitch", kind: "bits", user: "alguém", amount: 50 },
  );
});

test("normalizeAlert Twitch.GiftBomb reads user via generic extractor and gifts as amount", () => {
  assert.deepEqual(
    normalizeAlert("Twitch.GiftBomb", { data: { user: { name: "Gabi" }, gifts: 5 } }),
    { platform: "twitch", kind: "giftbomb", user: "Gabi", amount: 5 },
  );
  assert.deepEqual(
    normalizeAlert("Twitch.GiftBomb", { data: { displayName: "Gabi", gifts: 0 } }),
    { platform: "twitch", kind: "giftbomb", user: "Gabi" },
  );
});

test("normalizeAlert maps YouTube and Kick generic payloads", () => {
  assert.deepEqual(
    normalizeAlert("YouTube.SuperChat", {
      data: { user: { id: "u1", name: "Yt Viewer" }, message: "muito bom" },
    }),
    { platform: "youtube", kind: "superchat", user: "Yt Viewer", message: "muito bom" },
  );
  assert.deepEqual(
    normalizeAlert("YouTube.NewSponsor", { data: { displayName: "Membro YT" } }),
    { platform: "youtube", kind: "member", user: "Membro YT" },
  );
  assert.deepEqual(
    normalizeAlert("YouTube.MembershipGift", { data: { user: { login: "gift" }, count: 3 } }),
    { platform: "youtube", kind: "giftmember", user: "gift", amount: 3 },
  );
  assert.deepEqual(
    normalizeAlert("Kick.Follow", { data: { user: { name: "Kick User" } } }),
    { platform: "kick", kind: "follow", user: "Kick User" },
  );
  assert.deepEqual(
    normalizeAlert("Kick.Subscription", { data: { user: { login: "kicklogin" } } }),
    { platform: "kick", kind: "sub", user: "kicklogin" },
  );
  assert.deepEqual(
    normalizeAlert("Kick.Resubscription", { data: { userName: "Kick Name" } }),
    { platform: "kick", kind: "resub", user: "Kick Name" },
  );
  assert.deepEqual(
    normalizeAlert("Kick.GiftSubscription", { data: { user_name: "Kick Gift" } }),
    { platform: "kick", kind: "giftsub", user: "Kick Gift" },
  );
  assert.deepEqual(
    normalizeAlert("Kick.MassGiftSubscription", { data: { username: "Kick Mass" } }),
    { platform: "kick", kind: "giftbomb", user: "Kick Mass" },
  );
});

test("normalizeAlert cuts names to 50 chars, drops invalid numbers and logs key names when a name is missing", () => {
  assert.deepEqual(
    normalizeAlert("Twitch.Follow", { data: { user_name: "n".repeat(80) } }),
    { platform: "twitch", kind: "follow", user: "n".repeat(50) },
  );
  for (const viewers of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "42"]) {
    assert.deepEqual(
      normalizeAlert("Twitch.Raid", { data: { from_broadcaster_user_name: "Edu", viewers } }),
      { platform: "twitch", kind: "raid", user: "Edu" },
    );
  }
  const { lines, log } = alertLogs();
  const result = normalizeAlert("Kick.Follow", { data: { secretValue: "nao-pode-vazar", nested: { x: 1 } } }, log);
  assert.equal(result, null);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes("Kick.Follow"));
  assert.ok(lines[0].includes("secretValue"));
  assert.ok(lines[0].includes("nested"));
  assert.equal(lines[0].includes("nao-pode-vazar"), false);
});

test("normalizeAlert returns null without logging for unknown events or missing data", () => {
  const { lines, log } = alertLogs();
  assert.equal(normalizeAlert("Twitch.StreamOnline", { data: { startedAt: "x" } }, log), null);
  assert.equal(normalizeAlert("Twitch.Follow", null, log), null);
  assert.equal(normalizeAlert("Twitch.Follow", { data: null }, log), null);
  assert.equal(lines.length, 0);
});
