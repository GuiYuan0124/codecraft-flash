// In-browser device fixture, independent of the Rust implementations.
export function installArduinoLoader({ board, fault, application = false }) {
  const wio = board === 'arduino/wio-terminal',
    te = new TextEncoder(),
    td = new TextDecoder();
  const baseline = wio ? 0x4000 : 0;
  const flash = new Uint8Array(wio ? 0x80000 : 0x8000).fill(0xa6);
  const state = (window.deviceState = {
    opens: [],
    programs: 0,
    resets: 0,
    erases: 0,
    bootSelections: 0,
    signals: [],
    drains: 0
  });
  window.flashSnapshot = (start, end) => Array.from(flash.slice(start, end));
  let ptr = 0,
    raw = false,
    staging,
    eraseAddress = 0,
    input,
    drained = false,
    touched = false;
  function check(condition, msg) {
    if (!condition) throw Error(msg);
  }
  function reply(bytes) {
    for (let i = 0; i < bytes.length; i += 163)
      input.enqueue(bytes.slice(i, i + 163));
  }
  function command(bytes) {
    if (wio) {
      if (raw) {
        check(drained && bytes.length === 8192, 'undrained/incomplete block');
        staging = bytes.slice();
        raw = false;
        return;
      }
      const cmd = td.decode(bytes);
      if (cmd === 'V#')
        return reply(
          te.encode('v1.1 [Arduino:XYZ] Mar 12 2020 17:43:33\n\r\0')
        );
      if (cmd === 'w41002018,4#')
        return reply(Uint8Array.of(fault === 'chip' ? 3 : 1, 0x10, 6, 0x60));
      if (cmd === 'h41004012,2#') return reply(Uint8Array.of(1, 0));
      if (cmd === 'h41004010,2#') return reply(Uint8Array.of(0, 0));
      if (cmd === 'S20004000,00002000#') {
        raw = true;
        drained = false;
        return;
      }
      if (cmd === 'Y20004000,00000000#') {
        check(staging, 'no data');
        return reply(te.encode('Y\n\r'));
      }
      if (cmd === 'WE000ED0C,05FA0004#') {
        state.resets++;
        return;
      }
      if (cmd === 'W41004004,0000A501#') {
        check(
          eraseAddress >= baseline && !(eraseAddress % 8192),
          'protected erase'
        );
        state.erases++;
        flash.fill(0xff, eraseAddress, eraseAddress + 8192);
        return;
      }
      let m = /^W41004014,([0-9A-F]{8})#$/.exec(cmd);
      if (m) {
        eraseAddress = parseInt(m[1], 16);
        return;
      }
      m = /^Y([0-9A-F]{8}),00002000#$/.exec(cmd);
      if (m) {
        const start = parseInt(m[1], 16);
        check(
          start === eraseAddress && start >= baseline && staging,
          'bad flash block'
        );
        flash.set(staging, start);
        staging = undefined;
        state.programs++;
        return reply(te.encode('Y\n\r'));
      }
      if (/^(?:R[0-9A-F]{8},[0-9A-F]{8}#)+$/.test(cmd)) {
        for (const match of cmd.matchAll(/R([0-9A-F]{8}),([0-9A-F]{8})#/g)) {
          const start = parseInt(match[1], 16),
            size = parseInt(match[2], 16);
          check(
            size > 0 && size < 64,
            'stock CDC cannot DMA directly from flash'
          );
          check(start >= baseline && start + size <= flash.length, 'bad read');
          const data = flash.slice(start, start + size);
          if (fault === 'verify' && state.programs && start === baseline)
            data[0] ^= 1;
          reply(data);
        }
        return;
      }
      throw Error('unknown SAM-BA command');
    }
    check(bytes.at(-1) === 0x20, 'missing EOP');
    let out = [];
    switch (bytes[0]) {
      case 0x30:
        check(state.signals.length >= 2, 'missing reset pulse');
        break;
      case 0x75:
        out = [0x1e, 0x95, fault === 'chip' ? 0 : 0x0f];
        break;
      case 0x55:
        ptr = (bytes[1] | (bytes[2] << 8)) * 2;
        break;
      case 0x64:
        check(
          bytes.length === 133 && ptr % 128 === 0 && ptr + 128 <= 32256,
          'bad AVR write'
        );
        flash.set(bytes.slice(4, 132), ptr);
        state.programs++;
        break;
      case 0x74:
        check(bytes[2] === 128 && bytes[3] === 70, 'bad AVR read');
        out = Array.from(flash.slice(ptr, ptr + 128));
        if (fault === 'verify' && state.programs && ptr === 0) out[0] ^= 1;
        break;
      case 0x51:
        state.resets++;
        break;
      default:
        throw Error('unknown optiboot command');
    }
    reply(Uint8Array.from([0x14, ...out, 0x10]));
  }
  function port(pid) {
    let opened = false,
      stream;
    return {
      getInfo: () => ({
        usbVendorId: wio ? 0x2886 : 0x1a86,
        usbProductId: pid
      }),
      async open({ baudRate }) {
        check(!opened, 'busy');
        opened = true;
        state.opens.push(baudRate);
        this.readable = new ReadableStream({
          start(c) {
            input = c;
          }
        });
      },
      get writable() {
        check(opened, 'not open');
        return (stream ??= new WritableStream({
          write: command,
          close() {
            drained = true;
            state.drains++;
            stream = null;
          }
        }));
      },
      async setSignals(lines) {
        state.signals.push(lines);
      },
      async close() {
        opened = false;
        this.readable = null;
        stream = null;
        if (pid === 0x802d) touched = true;
      }
    };
  }
  const boot = port(wio ? 0x002d : 0x7523),
    app = port(0x802d);
  Object.defineProperty(navigator, 'serial', {
    value: {
      requestPort: async () => {
        if (application && !touched) return app;
        if (touched) state.bootSelections++;
        return boot;
      }
    }
  });
}
