// A stand-in resolver for the tests of the network boundary. The proxy of the test asks this server and no other,
// so the test can read here each name that was looked up. No name of these tests goes to a resolver on the internet.
//
// It prints one line for each question: "Q <type> <name>". Its answers:
//   rebind-at-<N>.<anything>   a public address for the first N-1 lookups of that name, then the address in
//                              REBIND_TO (a private address). This is the attack "DNS rebinding". The public address
//                              is an IPv6 address: the proxy has no route for IPv6, so a connection to it goes nowhere.
//   each other name            203.0.113.9, an address that is kept for documents. The proxy does not go to it.
import { createSocket } from "node:dgram";

const PUBLIC_IPV6 = [0x26, 0x06, 0x47, 0, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x11, 0x11], FOR_DOCUMENTS = [203, 0, 113, 9];
const REBIND_TO = (process.env.REBIND_TO || "172.17.0.1").split(".").map(Number);
const asked = new Map();

const server = createSocket("udp4");
server.on("message", (message, from) => {
  // The name of the question starts after the 12 bytes of the header: labels, each with its length before it.
  const labels = [];
  let at = 12;
  while (at < message.length && message[at] !== 0) { labels.push(message.subarray(at + 1, at + 1 + message[at]).toString("latin1")); at += message[at] + 1; }
  const name = labels.join(".").toLowerCase(), type = message.readUInt16BE(at + 1), question = message.subarray(12, at + 5);
  console.log(`Q ${type === 1 ? "A" : type === 28 ? "AAAA" : type} ${name}`);
  let address = null;
  const rebind = /^rebind-at-(\d+)\./.exec(name);
  if (rebind && (type === 1 || type === 28)) {
    // One lookup is a question for IPv4 and a question for IPv6. Each type has its own count, so the two agree.
    const count = (asked.get(`${type} ${name}`) ?? 0) + 1;
    asked.set(`${type} ${name}`, count);
    const isPublic = count < Number(rebind[1]);
    address = type === 28 ? (isPublic ? PUBLIC_IPV6 : null) : (isPublic ? null : REBIND_TO);
  } else if (type === 1) address = FOR_DOCUMENTS;
  const header = Buffer.alloc(12);
  message.copy(header, 0, 0, 2);
  header.writeUInt16BE(0x8180, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(address ? 1 : 0, 6);
  // The answer points back at the name of the question (0xc00c), with a time to live of 0 so that nothing keeps it.
  const answer = address ? Buffer.from([0xc0, 0x0c, 0, type, 0, 1, 0, 0, 0, 0, 0, address.length, ...address]) : Buffer.alloc(0);
  server.send(Buffer.concat([header, question, answer]), from.port, from.address);
});
server.bind(Number(process.env.PORT || 53), "0.0.0.0", () => console.log("the stand-in resolver listens"));
