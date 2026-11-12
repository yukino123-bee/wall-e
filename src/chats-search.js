'use strict';
// The chat agent runs this to look up our past chats: node chats-search.js <transcript folder> <words...>
const C = require('./chats-lib');

const [dir, ...q] = process.argv.slice(2);
const query = q.join(' ').trim();
if (!dir || !query) { console.error('usage: node chats-search.js <folder> <words>'); process.exit(2); }
console.log(C.reply(query, C.search(dir, query, C.AGENT_SHOW), 1500)); // longer answers than the chat shows, so the agent sees the whole point
