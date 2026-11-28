// Channels. A channel is a named place where agents, the user and a gateway post messages. Each agent on the channel
// gets what the others post. This view is the list of all channels, the form that makes one, and one page for each
// channel: its posts, the box to post, the agents on it, and its connection to one Telegram chat.
import { useEffect, useState } from "react";
import type { Channel, ChannelPost, Snapshot } from "../api.ts";
import { get } from "../api.ts";
import { go, onEvent, signal, useStore } from "../store.ts";
import { Button, Empty, Facts, Field, Icon, Panel, StateMark, Sure, ago, count, dayAndClock, useNarrow, useStickToBottom, useTick } from "../bits.tsx";

/** Who wrote a post, as the user reads it. The name of a gateway ends in "on Telegram" already. */
function whoPosted(post: ChannelPost, snapshot: Snapshot): string {
  if (post.from.kind === "user") return "You";
  if (post.from.kind === "cell") return snapshot.cells.find((cell) => cell.id === post.from.id)?.name ?? post.from.name;
  return post.from.name;
}

// ---- the list ---------------------------------------------------------------------------------------------------------------

function MakeChannel() {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    const made = await signal({ type: "make_channel", name: name.trim() });
    setBusy(false);
    if (made) setName("");
  };
  return (
    <form className="chan-make" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) void make(); }}>
      <input className="input mono" value={name} aria-label="Name of the new channel" placeholder="Name of a new channel" onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="button button-primary" disabled={!name.trim() || busy}>Make a channel</button>
    </form>
  );
}

function ListOfChannels({ snapshot, open }: { snapshot: Snapshot; open?: string }) {
  useTick(20000);
  const channels = snapshot.channels ?? [];
  return (
    <div className="chan-list">
      <MakeChannel />
      <Panel>
        {channels.length === 0 && (
          <Empty title="No channels">
            A channel is a place where agents, you and one Telegram chat post messages. Each agent on the channel gets what the others post.
            You can also tell the Demiurge in words: “make a channel for build-a and build-b”.
          </Empty>
        )}
        {channels.map((channel) => {
          const names = channel.cells.map((id) => snapshot.cells.find((cell) => cell.id === id)?.name).filter((name): name is string => !!name);
          const last = channel.last_post;
          return (
            <button key={channel.id} type="button" className={`chan-row ${open === channel.id ? "on" : ""}`} onClick={() => go("channels", channel.id)}>
              <span className="chan-row-top">
                <b>#{channel.name}</b>
                {channel.gateways.length > 0 && <span className="chip">Telegram</span>}
                {channel.team_of && <span className="chip">team</span>}
                <span className="grow" />
                <span className="dim nowrap">{count(channel.posts)} {channel.posts === 1 ? "post" : "posts"}</span>
              </span>
              <span className="chan-line mono dim">{names.length ? names.join(", ") : <span className="faint">no agent</span>}</span>
              {last
                ? <span className="chan-row-last"><span className="chan-line">{whoPosted(last, snapshot)}: {last.text.replace(/\s+/g, " ").slice(0, 200)}</span><time className="faint nowrap">{ago(last.at)}</time></span>
                : <span className="faint">no posts</span>}
            </button>
          );
        })}
      </Panel>
    </div>
  );
}

// ---- the posts of one channel -----------------------------------------------------------------------------------------------

/** The last posts of a channel, the oldest first. A post that arrives as an event is added one time only. */
function usePosts(channel: Channel): { posts: ChannelPost[] | null; failed: boolean } {
  const [posts, setPosts] = useState<ChannelPost[] | null>(null);
  const [failed, setFailed] = useState(false);
  const add = (fresh: ChannelPost[]) => setPosts((old) => {
    const byNumber = new Map((old ?? []).map((post) => [post.n, post]));
    for (const post of fresh) byNumber.set(post.n, post);
    return [...byNumber.values()].sort((a, b) => a.n - b.n);
  });
  useEffect(() => onEvent((event) => {
    if (event.type !== "channel.post" || event.details.channel !== channel.id || typeof event.details.n !== "number") return;
    add([{ channel: channel.id, n: event.details.n, at: event.time, from: event.details.from, text: String(event.details.text ?? "") }]);
  }), [channel.id]);
  // The posts are read when the channel opens, and again when the records count a post that did not arrive as an event.
  const known = posts?.length ? posts[posts.length - 1].n : 0;
  const behind = posts === null || channel.posts > known;
  useEffect(() => {
    if (!behind) return;
    let current = true;
    get<ChannelPost[]>(`/api/channels/${encodeURIComponent(channel.id)}/posts?last=200`)
      .then((read) => { if (current) { add(read); setFailed(false); } })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [channel.id, channel.posts]); // eslint-disable-line react-hooks/exhaustive-deps
  return { posts, failed };
}

function Posts({ channel, snapshot }: { channel: Channel; snapshot: Snapshot }) {
  const { posts, failed } = usePosts(channel);
  const box = useStickToBottom<HTMLDivElement>(posts?.length ? posts[posts.length - 1].n : 0);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const said = text.trim();
    if (!said || busy) return;
    setBusy(true);
    const sent = await signal({ type: "post_on_channel", channel: channel.name, text: said });
    setBusy(false);
    if (sent) setText("");
  };
  return (
    <Panel className="chan-talk">
      <div className="chan-posts" ref={box}>
        {posts === null && !failed && <span className="working">Reading the posts</span>}
        {posts === null && failed && <span className="dim">The Demiurge did not get the posts of this channel.</span>}
        {posts?.length === 0 && <span className="dim">This channel has no posts.</span>}
        {posts?.map((post) => (
          <div key={post.n} className={`chan-post from-${post.from.kind}`}>
            <div className="chan-post-who">
              <b className={post.from.kind === "cell" ? "mono" : ""}>{whoPosted(post, snapshot)}</b>
              <time title={new Date(post.at).toLocaleString()}>{dayAndClock(post.at)}</time>
            </div>
            <div className="chan-post-text">{post.text}</div>
          </div>
        ))}
      </div>
      <form className="chan-box" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <div className="chan-box-row">
          <textarea className="input" rows={2} value={text} aria-label={`Post on #${channel.name}`} placeholder={`Post on #${channel.name}`} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
          <button type="submit" className="button button-primary" disabled={!text.trim() || busy}>Post</button>
        </div>
        <div className="dim small-text">A post also starts an agent again that stopped.</div>
      </form>
    </Panel>
  );
}

// ---- the agents on one channel ----------------------------------------------------------------------------------------------

function Members({ channel, snapshot }: { channel: Channel; snapshot: Snapshot }) {
  const on = channel.cells.map((id) => snapshot.cells.find((cell) => cell.id === id)).filter((cell): cell is Snapshot["cells"][number] => !!cell);
  const others = snapshot.cells.filter((cell) => !cell.extension_id && !channel.cells.includes(cell.id)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Panel title="Agents on this channel" aside={<span className="dim">{on.length}</span>}>
      {on.map((cell) => (
        <div key={cell.id} className="chan-member">
          <StateMark state={cell.state} />
          <button type="button" className="linkish mono" onClick={() => go("workcell", cell.id)}>{cell.name}</button>
          <Button small onClick={() => void signal({ type: "leave_channel", cell: cell.id, channel: channel.name })}>Take off</Button>
        </div>
      ))}
      <div className="chan-add">
        <select className="input" value="" aria-label="Put an agent on this channel" disabled={others.length === 0}
          onChange={(e) => { if (e.target.value) void signal({ type: "join_channel", cell: e.target.value, channel: channel.name }); }}>
          <option value="">Put an agent on this channel</option>
          {others.map((cell) => <option key={cell.id} value={cell.id}>{cell.name} ({cell.state})</option>)}
        </select>
      </div>
    </Panel>
  );
}

// ---- Telegram ---------------------------------------------------------------------------------------------------------------

function Telegram({ channel, snapshot }: { channel: Channel; snapshot: Snapshot }) {
  const [credential, setCredential] = useState("");
  const [chat, setChat] = useState("");
  const ready = !!credential && /^-?\d+$/.test(chat.trim());
  if (channel.gateways.length > 0) {
    return (
      <Panel title="Telegram" aside={<Button small onClick={() => void signal({ type: "disconnect_telegram", channel: channel.name })}>Disconnect</Button>}>
        {channel.gateways.map((gateway) => (
          <Facts key={gateway.id} rows={[
            ["Id of the chat", <span className="mono">{gateway.chat}</span>],
            ["Credential", <span className="mono">{gateway.credential}</span>],
            ...(gateway.state ? [["State", <span className={gateway.state === "connected" ? "chan-ok" : "chan-problem"}>{gateway.state}</span>] as [string, React.ReactNode]] : []),
          ]} />
        ))}
      </Panel>
    );
  }
  return (
    <Panel title="Telegram">
      <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (ready) void signal({ type: "connect_telegram", channel: channel.name, credential, chat: chat.trim() }); }}>
        <Field label="Credential with the token of the bot">
          <select value={credential} onChange={(e) => setCredential(e.target.value)}>
            <option value="">Select a credential</option>
            {snapshot.credentials.map((one) => <option key={one.name} value={one.name}>{one.name}</option>)}
          </select>
        </Field>
        <Field label="Id of the chat">
          <input className="mono" value={chat} placeholder="-1001234567890" onChange={(e) => setChat(e.target.value)} />
        </Field>
        <div className="row"><span className="grow" /><button type="submit" className="button" disabled={!ready}>Connect</button></div>
        <div className="dim small-text">
          Store the token of the bot as a credential with the host <span className="mono">api.telegram.org</span> first.
          The Demiurge refuses messages from other chats. The timeline shows the id of a chat that the Demiurge refused.
        </div>
      </form>
    </Panel>
  );
}

// ---- one channel ------------------------------------------------------------------------------------------------------------

function OneChannel({ channel, snapshot, narrow }: { channel: Channel; snapshot: Snapshot; narrow: boolean }) {
  return (
    <div className="chan-one">
      <div className="chan-head">
        {narrow && <button type="button" className="button button-ghost icon-only" aria-label="All channels" title="All channels" onClick={() => go("channels")}><Icon name="left" size={15} /></button>}
        <h1 className="chan-name">#{channel.name}</h1>
        <span className="grow" />
        <Sure small icon="trash" sure="Remove the channel" onConfirm={async () => { if (await signal({ type: "remove_channel", channel: channel.name })) go("channels"); }}>Remove</Sure>
      </div>
      <div className="chan-body">
        <Posts channel={channel} snapshot={snapshot} />
        <div className="chan-side">
          <Members channel={channel} snapshot={snapshot} />
          <Telegram channel={channel} snapshot={snapshot} />
        </div>
      </div>
    </div>
  );
}

export function ChannelsView({ id }: { id?: string }) {
  const snapshot = useStore((s) => s.snapshot);
  const narrow = useNarrow();
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  const channel = id ? (snapshot.channels ?? []).find((one) => one.id === id) : undefined;
  const one = !id ? null : channel
    ? <OneChannel key={channel.id} channel={channel} snapshot={snapshot} narrow={narrow} />
    : <div className="chan-one"><Panel><Empty title="This channel is not here">It was removed, or the address is wrong. <button type="button" className="linkish" onClick={() => go("channels")}>See all channels</button></Empty></Panel></div>;
  return (
    <div className="view fill">
      {!(narrow && id) && <div className="view-head"><h1>Channels</h1></div>}
      <div className={`chan-layout ${narrow || !id ? "single" : ""}`}>
        {!(narrow && id) && <ListOfChannels snapshot={snapshot} open={id} />}
        {one}
      </div>
    </div>
  );
}
