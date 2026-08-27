"use strict";

/**
 * Broadcast context changes to anything else on the desk.
 *
 * The Grid modules are driven directly, but other devices and displays want to
 * know the same thing: a Tulip showing what the surface currently means, a QMK
 * keyboard whose host tool switches layers, a status bar. One UDP datagram of
 * JSON per change reaches all of them without this package needing to know what
 * any of them are.
 *
 * UDP because a missed datagram is not worth handling: the next context change
 * carries the whole state again, and a listener that just started can ask for
 * nothing — it simply waits for the next one.
 */

/**
 * @param {object} options
 * @param {string} options.host
 * @param {number} options.port
 * @param {() => {send: Function, close: Function}} [options.createSocket] injected for tests
 * @param {(message: string) => void} [options.log]
 */
function createAnnouncer({ host, port, createSocket, log = () => {} }) {
  let socket;

  function open() {
    if (socket) {
      return socket;
    }
    if (createSocket) {
      socket = createSocket();
      return socket;
    }
    // Required lazily: a bridge with no announce configured should not open a
    // socket at all.
    const dgram = require("dgram");
    socket = dgram.createSocket("udp4");
    socket.on("error", (error) => log(`announce: ${error.message}`));
    socket.unref();
    return socket;
  }

  return {
    announce(payload) {
      const message = Buffer.from(`${JSON.stringify(payload)}\n`);
      try {
        open().send(message, 0, message.length, port, host);
      } catch (error) {
        log(`announce: ${error.message}`);
      }
    },

    close() {
      if (!socket) {
        return;
      }
      try {
        socket.close();
      } catch (error) {
        // Already closed, or never opened successfully. Nothing to recover.
      }
      socket = undefined;
    },
  };
}

module.exports = { createAnnouncer };
