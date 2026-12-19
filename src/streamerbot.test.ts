import { test } from "node:test";
import assert from "node:assert/strict";
import { extractStreamStart, listenActionMatches, normalize, nextStatus } from "./streamerbot.ts";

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
