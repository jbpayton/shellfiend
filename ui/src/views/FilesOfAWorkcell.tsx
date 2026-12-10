// The files of a workcell: a list of one folder on the left, and one file on the right. It reads; it does not write.
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { addressWithTheToken, get, post, type Cell, type FileOfAWorkcell, type FolderOfAWorkcell } from "../api.ts";
import { Button, Empty, Icon, ago, bytes } from "../bits.tsx";

const pathQuery = (path: string) => `path=${encodeURIComponent(path)}`;
const join = (folder: string, name: string) => (folder.endsWith("/") ? folder + name : `${folder}/${name}`);
const parentOf = (path: string) => path.replace(/\/[^/]+\/?$/, "") || "/";
const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
const isAPage = (path: string) => /\.html?$/i.test(path);

export function FilesTab({ cell, available }: { cell: Cell; available: boolean }) {
  // An empty path is the work folder; the answer says which folder that is.
  const [path, setPath] = useState("");
  const [folder, setFolder] = useState<{ asked: string; found?: FolderOfAWorkcell; error?: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [file, setFile] = useState<{ asked: string; found?: FileOfAWorkcell; error?: string } | null>(null);
  const [asText, setAsText] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => { setPath(""); setOpen(null); }, [cell.id]);
  useEffect(() => {
    if (!available) return;
    let current = true;
    get<FolderOfAWorkcell>(`/api/cells/${cell.id}/files?${pathQuery(path)}`).then((found) => { if (current) setFolder({ asked: path, found }); }, (problem) => { if (current) setFolder({ asked: path, error: String(problem.message ?? problem) }); });
    return () => { current = false; };
  }, [cell.id, path, round, available]);
  useEffect(() => {
    if (!available || !open) { setFile(null); return; }
    let current = true;
    get<FileOfAWorkcell>(`/api/cells/${cell.id}/files/read?${pathQuery(open)}`).then((found) => { if (current) setFile({ asked: open, found }); }, (problem) => { if (current) setFile({ asked: open, error: String(problem.message ?? problem) }); });
    return () => { current = false; };
  }, [cell.id, open, round, available]);
  // An HTML file as it looks: the control plane gives an address for a frame. The address is asked for again when the file is read again.
  const [page, setPage] = useState<{ of: string; address?: string; error?: string } | null>(null);
  const pageWanted = !!open && isAPage(open) && !asText && file?.asked === open && file.found?.kind === "text";
  useEffect(() => {
    if (!available || !pageWanted || !open) { setPage(null); return; }
    let current = true;
    post<{ address: string }>(`/api/cells/${cell.id}/files/page-as-it-looks`, { path: open }).then((made) => { if (current) setPage({ of: open, address: made.address }); }, (problem) => { if (current) setPage({ of: open, error: String(problem.message ?? problem) }); });
    return () => { current = false; };
  }, [cell.id, open, pageWanted, round, available]);
  if (!available) return <Empty title="No files to show">The machine of this workcell does not run. Its files show here while the machine runs.</Empty>;
  const shown = folder?.asked === path ? folder : null, here = shown?.found;
  const read = file && file.asked === open ? file : null;
  const link = (kind: "download" | "archive", of: string) => addressWithTheToken(`/api/cells/${cell.id}/files/${kind}?${pathQuery(of)}`);
  const parts = here ? here.path.split("/").filter(Boolean) : [];
  return (
    <div className="filestab">
      <div className="files-list">
        <div className="files-head">
          <div className="files-path mono" title={here?.path}>
            <button type="button" className="linkish" onClick={() => setPath("/")}>/</button>
            {parts.map((part, n) => <Fragment key={n}><button type="button" className="linkish" onClick={() => setPath("/" + parts.slice(0, n + 1).join("/"))}>{part}</button>{n < parts.length - 1 && <span className="dim">/</span>}</Fragment>)}
          </div>
          <div className="row tight">
            <Button small icon="up" disabled={!here || here.path === "/"} onClick={() => here && setPath(parentOf(here.path))} title="Go to the folder that holds this folder">Up</Button>
            <Button small icon="folder" disabled={!here || here.path === here.work_folder} onClick={() => setPath("")} title={here ? `Go to the work folder: ${here.work_folder}` : "Go to the work folder"}>Work folder</Button>
            <span className="grow" />
            <Button small icon="refresh" onClick={() => setRound(round + 1)} title="Read the folder and the file again">Read again</Button>
          </div>
        </div>
        <div className="files-entries">
          {!shown && <div className="pad"><span className="working">Reading the folder</span></div>}
          {shown?.error && <Empty title="The Demiurge cannot read this folder">{shown.error}</Empty>}
          {here && here.entries.length === 0 && <div className="pad dim">This folder is empty.</div>}
          {here?.entries.map((entry) => {
            const full = join(here.path, entry.name), toFolder = entry.kind === "folder" || (entry.kind === "link" && entry.to_a_folder);
            return (
              <button key={entry.name} type="button" className={`files-entry${open === full ? " on" : ""}`} title={entry.kind === "link" ? `${entry.name}: a link to ${entry.link_to}` : `${entry.name}, changed ${ago(entry.changed_at)}`}
                onClick={() => (toFolder ? setPath(full) : setOpen(full))}>
                <Icon name={toFolder ? "folder" : "book"} size={13} />
                <span className="mono files-name">{entry.name}{toFolder ? "/" : ""}</span>
                <span className="dim files-size">{toFolder ? "" : bytes(entry.size)}</span>
              </button>
            );
          })}
          {here && here.not_shown > 0 && <div className="pad dim">{here.not_shown} more are not shown. Use the terminal to see all of them.</div>}
        </div>
        {here && <div className="files-foot"><a className="button small" href={link("archive", here.path)} title="Download this folder and all that is in it as one .tar.gz file">Download this folder</a></div>}
      </div>
      <div className="files-view">
        {!open && <Empty title="No file is open">Select a file in the list to read it.</Empty>}
        {open && !read && <div className="pad"><span className="working">Reading the file</span></div>}
        {read?.error && <Empty title="The Demiurge cannot read this file">{read.error}</Empty>}
        {read?.found && (
          <>
            <div className="files-view-head">
              <span className="mono grow files-name" title={read.found.path}>{here && read.found.path.startsWith(here.work_folder + "/") ? read.found.path.slice(here.work_folder.length + 1) : read.found.path}</span>
              <span className="dim">{bytes(read.found.size)} · changed {ago(read.found.changed_at)}</span>
              {read.found.kind === "text" && (isMarkdown(read.found.path) || isAPage(read.found.path)) && (
                <div className="segmented"><button type="button" className={asText ? "" : "on"} onClick={() => setAsText(false)}>As it looks</button><button type="button" className={asText ? "on" : ""} onClick={() => setAsText(true)}>As text</button></div>
              )}
              <a className="button small" href={link("download", read.found.path)} title="Download this file">Download</a>
            </div>
            {read.found.kind === "text" && isAPage(read.found.path) && !asText && (
              <div className="files-page">
                <div className="note">The page shows with its style sheets and its pictures. Scripts do not run here, and the page gets nothing from other sites. To see a page with its scripts at work, use the browser of the agent.</div>
                {page?.error && <Empty title="The Demiurge cannot show this page">{page.error}</Empty>}
                {page?.address && page.of === open && <iframe key={page.address} className="files-page-frame" title={read.found.path} src={page.address} sandbox="" referrerPolicy="no-referrer" />}
              </div>
            )}
            <div className="files-view-body" style={read.found.kind === "text" && isAPage(read.found.path) && !asText ? { display: "none" } : undefined}>
              {read.found.kind === "binary" && <Empty title="This file is not text">Download the file to open it on your computer.</Empty>}
              {read.found.kind === "image" && <img className="files-image" src={link("download", read.found.path)} alt={read.found.path} />}
              {read.found.kind === "text" && read.found.cut && <div className="note">This file is large. Only its first part shows here. Download the file to read all of it.</div>}
              {read.found.kind === "text" && (isMarkdown(read.found.path) && !asText ? <Markdown text={read.found.text ?? ""} /> : <pre className="files-text">{read.found.text}</pre>)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---- Markdown as it looks -------------------------------------------------------------------------------------------
// Made as elements, with no HTML from the file: an agent wrote the file.

function inline(text: string, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\b_[^_\s][^_]*_\b)|(\[[^\]]+\]\([^)\s]+\))/;
  let rest = text, n = 0;
  while (rest) {
    const found = pattern.exec(rest);
    if (!found) { out.push(rest); break; }
    if (found.index > 0) out.push(rest.slice(0, found.index));
    const piece = found[0], id = `${key}-${n++}`;
    if (found[1]) out.push(<code key={id}>{piece.slice(1, -1)}</code>);
    else if (found[2]) out.push(<strong key={id}>{inline(piece.slice(2, -2), n)}</strong>);
    else if (found[3] || found[4]) out.push(<em key={id}>{inline(piece.slice(1, -1), n)}</em>);
    else {
      const [, label, address] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(piece)!;
      out.push(/^https?:\/\//.test(address) ? <a key={id} href={address} target="_blank" rel="noopener noreferrer">{label}</a> : <span key={id} title={address}>{label}</span>);
    }
    rest = rest.slice(found.index + piece.length);
  }
  return out;
}

function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const out: ReactNode[] = [], lines = text.replace(/\r\n/g, "\n").split("\n");
    let i = 0;
    const isStart = (line: string) => /^(#{1,6} |```|> ?|\s*[-*+] |\s*\d+[.)] |(-{3,}|\*{3,}|_{3,})\s*$)/.test(line);
    while (i < lines.length) {
      const line = lines[i], key = i;
      if (!line.trim()) { i++; continue; }
      const heading = /^(#{1,6}) +(.*)$/.exec(line);
      if (heading) { const Tag = `h${Math.min(4, heading[1].length)}` as "h1"; out.push(<Tag key={key}>{inline(heading[2].replace(/ #+\s*$/, ""))}</Tag>); i++; continue; }
      if (line.startsWith("```")) {
        const code: string[] = [];
        for (i++; i < lines.length && !lines[i].startsWith("```"); i++) code.push(lines[i]);
        i++;
        out.push(<pre key={key}>{code.join("\n")}</pre>);
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push(<hr key={key} />); i++; continue; }
      if (/^> ?/.test(line)) {
        const quoted: string[] = [];
        for (; i < lines.length && /^> ?/.test(lines[i]); i++) quoted.push(lines[i].replace(/^> ?/, ""));
        out.push(<blockquote key={key}>{quoted.map((one, n) => <Fragment key={n}>{inline(one, n)}{n < quoted.length - 1 && <br />}</Fragment>)}</blockquote>);
        continue;
      }
      const item = /^\s*([-*+]|\d+[.)]) +/;
      if (item.test(line)) {
        const numbered = /^\s*\d/.test(line), items: string[] = [];
        for (; i < lines.length && (item.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length)); i++) {
          if (item.test(lines[i])) items.push(lines[i].replace(item, "")); else items[items.length - 1] += ` ${lines[i].trim()}`;
        }
        const List = numbered ? "ol" : "ul";
        out.push(<List key={key}>{items.map((one, n) => <li key={n}>{inline(one, n)}</li>)}</List>);
        continue;
      }
      const paragraph: string[] = [];
      for (; i < lines.length && lines[i].trim() && !(paragraph.length && isStart(lines[i])); i++) paragraph.push(lines[i]);
      out.push(<p key={key}>{paragraph.map((one, n) => <Fragment key={n}>{inline(one, n)}{n < paragraph.length - 1 && " "}</Fragment>)}</p>);
    }
    return out;
  }, [text]);
  return <div className="files-markdown">{blocks}</div>;
}
