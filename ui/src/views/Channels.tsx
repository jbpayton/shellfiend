// Channels. A channel is a named place where agents, the user and a gateway post messages. Each agent on the channel
// gets what the others post. This view is the list of all channels, the form that makes one, and one page for each
// channel: its posts, the box to post, the agents on it, and its connection to one Telegram chat.
import { useEffect, useState } from "react";
import type { Channel, ChannelPost, Snapshot } from "../api.ts";
import { get, post } from "../api.ts";
import { attempt, go, onEvent, signal, useStore } from "../store.ts";
import { QrCode } from "./Broker.tsx";
import { Button, Empty, Facts, Field, Icon, Panel, StateMark, Sure, ago, count, dayAndClock, useNarrow, useStickToBottom, useTick } from "../bits.tsx";

/** Who wrote a post, as the user reads it. The name of a gateway ends in "on Telegram" already. */
function whoPosted(post: ChannelPost, snapshot: Snapshot): string {
  if (post.from.kind === "user") return "You";
  if (post.from.kind === "demiurge") return "The Demiurge";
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
  const all = snapshot.channels ?? [];
  const channels = all.filter((channel) => !channel.archived_at), archived = all.filter((channel) => channel.archived_at);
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
                {channel.demiurge && <span className="chip" title="The Demiurge listens on this channel">Demiurge</span>}
                {channel.agents_not_on_it === "join_freely" && <span className="chip" title="An agent joins this channel, and nobody is asked">open</span>}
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
      {archived.length > 0 && (
        <details className="chan-archived" open={archived.some((channel) => channel.id === open)}>
          <summary className="dim small-text">Archived channels ({archived.length})</summary>
          <Panel>
            {archived.map((channel) => (
              <button key={channel.id} type="button" className={`chan-row ${open === channel.id ? "on" : ""}`} onClick={() => go("channels", channel.id)}>
                <span className="chan-row-top">
                  <b className="dim">#{channel.name}</b>
                  <span className="grow" />
                  <span className="dim nowrap">{count(channel.posts)} {channel.posts === 1 ? "post" : "posts"}</span>
                </span>
                <span className="faint">archived {ago(channel.archived_at!)}</span>
              </button>
            ))}
          </Panel>
        </details>
      )}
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
      {channel.archived_at && <div className="pad dim small-text">This channel is archived. Restore it to post on it.</div>}
      {!channel.archived_at && <form className="chan-box" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <div className="chan-box-row">
          <textarea className="input" rows={2} value={text} aria-label={`Post on #${channel.name}`} placeholder={`Post on #${channel.name}`} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
          <button type="submit" className="button button-primary" disabled={!text.trim() || busy}>Post</button>
        </div>
        <div className="dim small-text">A post also starts an agent again that stopped.</div>
      </form>}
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
          <StateMark state={cell.state} stays={cell.stays} />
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
      <div className="pad stack">
        <Field label="Agents that are not on this channel">
          <select className="input" value={channel.agents_not_on_it ?? (channel.team_of ? "do_not_see_it" : "ask_to_join")}
            onChange={(e) => void signal({ type: "set_channel_for_agents", channel: channel.name, agents: e.target.value })}>
            <option value="ask_to_join">ask you to join it</option>
            <option value="join_freely">join it, and nobody is asked</option>
            <option value="do_not_see_it">do not see it</option>
          </select>
        </Field>
        <div className="dim small-text">
          {(channel.agents_not_on_it ?? (channel.team_of ? "do_not_see_it" : "ask_to_join")) === "ask_to_join" && "An agent sees this channel in its list. Its request to join waits for you."}
          {channel.agents_not_on_it === "join_freely" && "Each agent can put itself on this channel. The page of each workcell shows the channel as a way out."}
          {(channel.agents_not_on_it ?? (channel.team_of ? "do_not_see_it" : "")) === "do_not_see_it" && "Only you put an agent on this channel."}
        </div>
      </div>
    </Panel>
  );
}

// ---- the Demiurge on one channel --------------------------------------------------------------------------------------------

function DemiurgeOnChannel({ channel }: { channel: Channel }) {
  return (
    <Panel title="The Demiurge">
      <div className="pad stack">
        <label className="check"><input type="checkbox" checked={!!channel.demiurge} onChange={(e) => void signal({ type: "set_demiurge_on_channel", channel: channel.name, on: e.target.checked })} />The Demiurge listens on this channel</label>
        <div className="dim small-text">
          The Demiurge answers what a person posts here. Answer “yes” to confirm what it proposes. A change that widens access is confirmed only in the cockpit.
          {channel.gateways.map((gateway) => (
            <div key={gateway.id} style={{ marginTop: 4 }}>
              {!gateway.chat.startsWith("-") ? "The person of the Telegram chat of this channel can talk to the Demiurge."
                : gateway.owner ? `From the Telegram group of this channel, only ${gateway.owner.name} can talk to the Demiurge: ${gateway.owner.name} connected the group. The agents see what the other persons write.`
                : "The Telegram group of this channel was connected with its id and with no code, so the Demiurge answers nobody in it. To change that, disconnect the group and connect it again with a code."}
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

// ---- Telegram ---------------------------------------------------------------------------------------------------------------

function Telegram({ channel, snapshot }: { channel: Channel; snapshot: Snapshot }) {
  const [credential, setCredential] = useState("");
  const [chat, setChat] = useState("");
  const [token, setToken] = useState("");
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
  const signUp = channel.telegram_sign_up;
  if (signUp) {
    const minutes = Math.max(0, Math.ceil((Date.parse(signUp.expires_at) - Date.now()) / 60_000));
    return (
      <Panel title="Telegram" aside={<Button small onClick={() => void signal({ type: "cancel_telegram_sign_up", channel: channel.name })}>Stop</Button>}>
        <div className="pad stack">
          <div>Scan this code with the camera of the phone that has Telegram. Telegram opens the bot <span className="mono" style={{ overflowWrap: "anywhere" }}>@{signUp.bot}</span>. Push <b>Start</b> there.</div>
          <QrCode text={signUp.link} label="A code to scan with a phone. It opens the bot in Telegram and sends the code of this channel." />
          <Facts rows={[
            ["Link", <a className="mono" href={signUp.link} target="_blank" rel="noreferrer">{signUp.link}</a>],
            ["Code", <span className="mono">{signUp.code}</span>],
            ["Good for", minutes === 1 ? "1 minute" : `${minutes} minutes`],
            ...(signUp.wrong ? [["Wrong codes", `${signUp.wrong} of 5`] as [string, React.ReactNode]] : []),
          ]} />
          <div className="dim small-text">
            The chat that sends this code becomes the chat of this channel. The code is good one time.
            If Telegram shows the bot and no code goes out, type the code in the chat.
            For a group: add the bot to the group and send <span className="mono" style={{ overflowWrap: "anywhere" }}>/start@{signUp.bot} {signUp.code}</span> there.
          </div>
        </div>
      </Panel>
    );
  }
  const bots = snapshot.credentials.filter((one) => one.hosts.includes("api.telegram.org"));
  const withToken = async () => {
    if (await attempt(() => post(`/api/channels/${channel.id}/telegram`, { token: token.trim() })) !== undefined) setToken("");
  };
  return (
    <Panel title="Telegram">
      <div className="pad stack">
        {bots.length > 0 && (
          <>
            <Field label="A bot that you stored">
              <select value={credential} onChange={(e) => setCredential(e.target.value)}>
                <option value="">Select a bot</option>
                {bots.map((one) => <option key={one.name} value={one.name}>{one.name}</option>)}
              </select>
            </Field>
            <div className="row"><span className="grow" /><button type="button" className="button" disabled={!credential} onClick={() => void signal({ type: "start_telegram_sign_up", channel: channel.name, credential })}>Connect with a code</button></div>
          </>
        )}
        <details open={bots.length === 0}>
          <summary className="dim small-text">Connect a new bot</summary>
          <div className="stack" style={{ marginTop: 8 }}>
            <div><b>1.</b> Scan this code with the phone that has Telegram. It opens BotFather. Send <span className="mono">/newbot</span> there and give the bot a name. BotFather gives you a token.</div>
            <QrCode text="https://t.me/BotFather" size={132} label="A code to scan with a phone. It opens BotFather in Telegram." />
            <div><b>2.</b> Put the token here. The Demiurge stores it as a credential, and no agent gets it.</div>
            <form className="stack" onSubmit={(e) => { e.preventDefault(); if (token.trim()) void withToken(); }}>
              <input className="mono" type="password" autoComplete="off" value={token} placeholder="123456789:AA…" aria-label="Token of the bot" onChange={(e) => setToken(e.target.value)} />
              <div className="row"><span className="grow" /><button type="submit" className="button" disabled={!token.trim()}>Connect</button></div>
            </form>
            <div className="dim small-text"><b>3.</b> Then this panel shows a code to scan. The chat that sends that code becomes the chat of this channel, and the Demiurge refuses each other chat.</div>
          </div>
        </details>
        {bots.length > 0 && (
          <details>
            <summary className="dim small-text">Connect with the id of a chat</summary>
            <form className="stack" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); if (ready) void signal({ type: "connect_telegram", channel: channel.name, credential, chat: chat.trim() }); }}>
              <Field label="Id of the chat">
                <input className="mono" value={chat} placeholder="-1001234567890" onChange={(e) => setChat(e.target.value)} />
              </Field>
              <div className="row"><span className="grow" /><button type="submit" className="button" disabled={!ready}>Connect</button></div>
            </form>
          </details>
        )}
      </div>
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
        {channel.archived_at && <span className="chip">archived</span>}
        <span className="grow" />
        {channel.archived_at
          ? <Button small onClick={() => void signal({ type: "restore_channel", channel: channel.name })} title="Bring the channel back with its posts. No agent is on it.">Restore</Button>
          : <Sure small kind="plain" sure="Archive the channel" title="Keep the posts and take each agent off the channel." onConfirm={() => void signal({ type: "archive_channel", channel: channel.name })}>Archive</Sure>}
        <Sure small icon="trash" sure="Remove the channel" onConfirm={async () => { if (await signal({ type: "remove_channel", channel: channel.name })) go("channels"); }}>Remove</Sure>
      </div>
      <div className="chan-body">
        <Posts channel={channel} snapshot={snapshot} />
        {!channel.archived_at && <div className="chan-side">
          <Members channel={channel} snapshot={snapshot} />
          <DemiurgeOnChannel channel={channel} />
          <Telegram channel={channel} snapshot={snapshot} />
        </div>}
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
