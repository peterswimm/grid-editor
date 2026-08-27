"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAnnouncer } = require("../lib/announce");

function fakeSocket() {
  const sent = [];
  let closed = false;
  return {
    sent,
    get closed() {
      return closed;
    },
    socket: {
      send(message, offset, length, port, host) {
        sent.push({ text: message.toString(), port, host });
      },
      close() {
        closed = true;
      },
    },
  };
}

test("announces one JSON line per datagram", () => {
  const fake = fakeSocket();
  const announcer = createAnnouncer({
    host: "tulip.local",
    port: 9009,
    createSocket: () => fake.socket,
  });

  announcer.announce({
    type: "context",
    id: 1,
    name: "ableton/session",
    page: 1,
  });

  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0].host, "tulip.local");
  assert.equal(fake.sent[0].port, 9009);
  assert.equal(
    fake.sent[0].text,
    '{"type":"context","id":1,"name":"ableton/session","page":1}\n',
  );
  // The trailing newline lets a listener treat a datagram and a stream alike.
  assert.ok(fake.sent[0].text.endsWith("\n"));
  assert.deepEqual(JSON.parse(fake.sent[0].text), {
    type: "context",
    id: 1,
    name: "ableton/session",
    page: 1,
  });
});

test("opens the socket once and reuses it", () => {
  let created = 0;
  const fake = fakeSocket();
  const announcer = createAnnouncer({
    host: "127.0.0.1",
    port: 1,
    createSocket: () => {
      created += 1;
      return fake.socket;
    },
  });

  announcer.announce({ type: "context", id: 1 });
  announcer.announce({ type: "context", id: 2 });

  assert.equal(created, 1);
  assert.equal(fake.sent.length, 2);
});

test("a send failure is logged, not thrown — the hardware still got its update", () => {
  const logs = [];
  const announcer = createAnnouncer({
    host: "127.0.0.1",
    port: 1,
    createSocket: () => ({
      send() {
        throw new Error("network is down");
      },
      close() {},
    }),
    log: (message) => logs.push(message),
  });

  assert.doesNotThrow(() => announcer.announce({ type: "context", id: 1 }));
  assert.ok(logs.some((line) => /network is down/.test(line)));
});

test("close is idempotent and reopens on the next announce", () => {
  const fake = fakeSocket();
  const announcer = createAnnouncer({
    host: "127.0.0.1",
    port: 1,
    createSocket: () => fake.socket,
  });

  announcer.announce({ type: "context", id: 1 });
  announcer.close();
  assert.equal(fake.closed, true);
  assert.doesNotThrow(() => announcer.close());

  announcer.announce({ type: "context", id: 2 });
  assert.equal(fake.sent.length, 2);
});

test("no socket is opened until something is announced", () => {
  let created = 0;
  const announcer = createAnnouncer({
    host: "127.0.0.1",
    port: 1,
    createSocket: () => {
      created += 1;
      return fakeSocket().socket;
    },
  });

  announcer.close();
  assert.equal(created, 0);
});
