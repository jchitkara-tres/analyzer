import { useState, useCallback, useRef, useEffect } from "react";

const FONT = "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap";
function injectFont() { if (!document.querySelector('link[href*="IBM+Plex"]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = FONT; document.head.appendChild(l); } }

const T = {
  bg: "#F8F9FB", white: "#FFFFFF", border: "#E5E7EB", borderLight: "#F0F1F3",
  primary: "#5B47E0", primaryLight: "#EDE9FE",
  text: "#1A1D2E", textSecondary: "#6B7280", textMuted: "#9CA3AF",
  green: "#10B981", greenBg: "#ECFDF5", greenText: "#065F46",
  red: "#EF4444", redBg: "#FEF2F2", redText: "#991B1B", orange: "#F59E0B",
  font: "'IBM Plex Sans', -apple-system, sans-serif", mono: "'IBM Plex Mono', monospace",
  radius: 8, radiusLg: 12,
};

/* ── CSV ── */
function parseCSV(text) {
  const rows = []; let cur = "", inQ = false;
  for (const line of text.split(/\r?\n/)) {
    if (inQ) { cur += "\n" + line; if ((cur.match(/"/g) || []).length % 2 === 0) { inQ = false; rows.push(parseLine(cur)); cur = ""; } }
    else { if ((line.match(/"/g) || []).length % 2 !== 0) { inQ = true; cur = line; } else if (line.trim()) rows.push(parseLine(line)); }
  } return rows;
}
function parseLine(line) {
  const res = []; let cell = "", q = false;
  for (let i = 0; i < line.length; i++) { const ch = line[i]; if (q) { if (ch === '"' && line[i+1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; } else { if (ch === '"') q = true; else if (ch === ',') { res.push(cell.trim()); cell = ""; } else cell += ch; } }
  res.push(cell.trim()); return res;
}

/* ── Processing ── */
function processFile(name, rows) {
  const hdr = rows[0].map(h => h.toLowerCase().trim());
  const tsI = hdr.findIndex(h => h === "timestamp"), biI = hdr.findIndex(h => h.includes("balance impact")), rbI = hdr.findIndex(h => h.includes("running balance"));
  if (tsI < 0 || biI < 0) return { name, error: "Missing Timestamp or Balance Impact column", rawData: [], wallets: [], tokens: [], stats: null };
  const wI = hdr.findIndex(h => h === "belongs to address") >= 0 ? hdr.findIndex(h => h === "belongs to address") : hdr.findIndex(h => h === "belongs to");
  const tI = hdr.findIndex(h => h === "original currency symbol") >= 0 ? hdr.findIndex(h => h === "original currency symbol") : hdr.findIndex(h => h === "currency group symbol");
  const hashI = hdr.findIndex(h => h === "transaction hash"), dirI = hdr.findIndex(h => h === "direction"), labelI = hdr.findIndex(h => h === "event label"), rollI = hdr.findIndex(h => h.includes("is rollup"));

  const rawData = rows.slice(1).map(r => {
    const ts = new Date(r[tsI]);
    return { ts, bi: parseFloat((r[biI]||"0").replace(/,/g,""))||0, rb: rbI>=0 ? parseFloat((r[rbI]||"0").replace(/,/g,""))||0 : null,
      wallet: wI>=0 ? (r[wI]||"Unknown").trim() : "All", token: tI>=0 ? (r[tI]||"Unknown").trim() : "All",
      hash: hashI>=0 ? (r[hashI]||"") : "", direction: dirI>=0 ? (r[dirI]||"") : "", label: labelI>=0 ? (r[labelI]||"") : "",
      isRollup: rollI>=0 ? (r[rollI]||"").toUpperCase()==="TRUE" : false };
  }).filter(d => !isNaN(d.ts.getTime())).sort((a,b) => a.ts - b.ts);

  const stats = precomputeStats(rawData);
  return { name, error: null, rawData, wallets: [...new Set(rawData.map(d=>d.wallet))].sort(), tokens: [...new Set(rawData.map(d=>d.token))].sort(), totalRows: rawData.length, stats };
}

/* ── Pre-compute at load ── */
function precomputeStats(data) {
  const monthly = {}, dirs = {}, labels = {};
  const hashBI = new Map();
  // Per-hash label tracking for cross-file analysis
  const hashLabels = new Map();

  for (const d of data) {
    const k = `${d.ts.getFullYear()}-${String(d.ts.getMonth()+1).padStart(2,"0")}`;
    if (!monthly[k]) monthly[k] = { key: k, txns: 0, bi: 0, lastRB: null };
    monthly[k].txns++; monthly[k].bi += d.bi;
    if (d.rb !== null) monthly[k].lastRB = d.rb;

    const dir = d.direction || "(empty)";
    if (!dirs[dir]) dirs[dir] = { c: 0, bi: 0 }; dirs[dir].c++; dirs[dir].bi += d.bi;

    const lbl = d.label || "(empty)";
    if (!labels[lbl]) labels[lbl] = { c: 0, bi: 0 }; labels[lbl].c++; labels[lbl].bi += d.bi;

    if (d.hash) {
      hashBI.set(d.hash, (hashBI.get(d.hash) || 0) + d.bi);
      if (!hashLabels.has(d.hash)) hashLabels.set(d.hash, new Set());
      if (d.label) hashLabels.get(d.hash).add(d.label);
    }
  }

  const months = Object.values(monthly).sort((a,b) => a.key.localeCompare(b.key));
  let cum = 0;
  for (const m of months) { cum += m.bi; m.cumulative = cum; }

  const transitions = [];
  let prevRB = null;
  for (const d of data) {
    if (d.rb !== null && prevRB !== null) {
      if ((prevRB >= 0 && d.rb < 0) || (prevRB < 0 && d.rb >= 0))
        transitions.push({ ts: d.ts.toISOString().slice(0,19), from: prevRB, to: d.rb, bi: d.bi, label: d.label, hash: d.hash.slice(0,16) });
    }
    if (d.rb !== null) prevRB = d.rb;
  }

  let minRB = null, maxRB = null;
  for (const d of data) {
    if (d.rb !== null) {
      if (minRB === null || d.rb < minRB.rb) minRB = { rb: d.rb, ts: d.ts.toISOString().slice(0,10) };
      if (maxRB === null || d.rb > maxRB.rb) maxRB = { rb: d.rb, ts: d.ts.toISOString().slice(0,10) };
    }
  }
  const firstRB = data.find(d => d.rb !== null);
  const lastRB = [...data].reverse().find(d => d.rb !== null);

  return { months, dirs, labels, hashBI, hashLabels, transitions, minRB, maxRB,
    firstRB: firstRB ? { rb: firstRB.rb, ts: firstRB.ts.toISOString().slice(0,10) } : null,
    lastRB: lastRB ? { rb: lastRB.rb, ts: lastRB.ts.toISOString().slice(0,10) } : null,
    dateRange: data.length > 0 ? [data[0].ts.toISOString().slice(0,10), data[data.length-1].ts.toISOString().slice(0,10)] : null,
  };
}

/* ── Pre-compute cross-file stats (called once when 2nd file loads) ── */
function computeCrossFileStats(stats1, stats2) {
  const h1 = stats1.hashBI, h2 = stats2.hashBI;
  let commonCount = 0, only1Count = 0, only2Count = 0;
  let mismatchCount = 0;
  const topMismatches = [];
  const only1Labels = {}, only2Labels = {};
  let only1BI = 0, only2BI = 0;

  for (const [hash, bi1] of h1) {
    if (h2.has(hash)) {
      commonCount++;
      const diff = bi1 - h2.get(hash);
      if (Math.abs(diff) >= 0.01) {
        mismatchCount++;
        if (topMismatches.length < 10) topMismatches.push({ hash: hash.slice(0,20), bi1, bi2: h2.get(hash), diff });
      }
    } else {
      only1Count++;
      only1BI += bi1;
      const lbls = stats1.hashLabels.get(hash);
      const lbl = lbls && lbls.size > 0 ? [...lbls].join(",") : "(empty)";
      if (!only1Labels[lbl]) only1Labels[lbl] = { c: 0, bi: 0 };
      only1Labels[lbl].c++; only1Labels[lbl].bi += bi1;
    }
  }
  for (const [hash, bi2] of h2) {
    if (!h1.has(hash)) {
      only2Count++;
      only2BI += bi2;
      const lbls = stats2.hashLabels.get(hash);
      const lbl = lbls && lbls.size > 0 ? [...lbls].join(",") : "(empty)";
      if (!only2Labels[lbl]) only2Labels[lbl] = { c: 0, bi: 0 };
      only2Labels[lbl].c++; only2Labels[lbl].bi += bi2;
    }
  }
  topMismatches.sort((a,b) => Math.abs(b.diff) - Math.abs(a.diff));

  return { commonCount, only1Count, only2Count, mismatchCount, topMismatches, only1Labels, only2Labels, only1BI, only2BI, h1Size: h1.size, h2Size: h2.size };
}

function computeMonthly(rawData, wallet, token) {
  let f = rawData;
  if (wallet && wallet !== "All") f = f.filter(d => d.wallet === wallet);
  if (token && token !== "All") f = f.filter(d => d.token === token);
  const mm = {};
  for (const d of f) { const k = `${d.ts.getFullYear()}-${String(d.ts.getMonth()+1).padStart(2,"0")}`; if (!mm[k]) mm[k]={key:k,txns:0,monthlyImpact:0,lastRB:null}; mm[k].txns++; mm[k].monthlyImpact+=d.bi; if(d.rb!==null)mm[k].lastRB=d.rb; }
  const months = Object.values(mm).sort((a,b) => a.key.localeCompare(b.key));
  let cum = 0; for (const m of months) { cum += m.monthlyImpact; m.cumulative = cum; }
  return { months, filteredCount: f.length };
}

/* ── Build compact context for analysis ── */
function buildDataContext(results, crossStats) {
  let ctx = "";
  for (let i = 0; i < results.length; i++) {
    const r = results[i]; if (r.error || !r.stats) continue;
    const s = r.stats;
    ctx += `\nFILE ${i+1}: "${r.name}" (${r.totalRows} rows)\n`;
    ctx += `Wallets: ${r.wallets.join(", ")} | Tokens: ${r.tokens.join(", ")}\n`;
    if (s.dateRange) ctx += `Range: ${s.dateRange[0]} to ${s.dateRange[1]}\n`;

    ctx += `Monthly:\n`;
    for (const m of s.months) ctx += `${m.key}|${m.txns}|${m.bi.toFixed(4)}|${m.cumulative.toFixed(4)}|${m.lastRB!==null?m.lastRB.toFixed(4):'?'}\n`;

    ctx += `Directions: `;
    ctx += Object.entries(s.dirs).map(([d,v])=>`${d}:${v.c}txns/${v.bi.toFixed(4)}`).join(", ") + "\n";

    ctx += `Labels: `;
    ctx += Object.entries(s.labels).sort((a,b)=>Math.abs(b[1].bi)-Math.abs(a[1].bi)).slice(0,10).map(([l,v])=>`${l}:${v.c}txns/${v.bi.toFixed(4)}`).join(", ") + "\n";

    if (s.transitions.length > 0) {
      ctx += `RB sign changes (${s.transitions.length} total):\n`;
      for (const t of s.transitions.slice(0,15)) ctx += `${t.ts}|${t.from.toFixed(2)}->${t.to.toFixed(2)}|BI=${t.bi.toFixed(4)}|${t.label}\n`;
    }
    if (s.firstRB) ctx += `First RB:${s.firstRB.rb.toFixed(4)}(${s.firstRB.ts}) Last RB:${s.lastRB?.rb.toFixed(4)}(${s.lastRB?.ts})\n`;
    if (s.minRB) ctx += `Low RB:${s.minRB.rb.toFixed(4)}(${s.minRB.ts}) High RB:${s.maxRB?.rb.toFixed(4)}(${s.maxRB?.ts})\n`;
  }

  if (crossStats) {
    const cs = crossStats;
    ctx += `\nCROSS-FILE:\n`;
    ctx += `F1 hashes:${cs.h1Size} F2 hashes:${cs.h2Size} Common:${cs.commonCount} OnlyF1:${cs.only1Count} OnlyF2:${cs.only2Count}\n`;
    ctx += `Mismatched common:${cs.mismatchCount}\n`;
    if (cs.topMismatches.length > 0) {
      ctx += `Top mismatches:\n`;
      for (const m of cs.topMismatches) ctx += `${m.hash}...|F1=${m.bi1.toFixed(4)}|F2=${m.bi2.toFixed(4)}|D=${m.diff.toFixed(4)}\n`;
    }
    ctx += `F1-only: ${cs.only1Count}h BI=${cs.only1BI.toFixed(4)}\n`;
    for (const [k,v] of Object.entries(cs.only1Labels)) ctx += `  ${k}:${v.c}/${v.bi.toFixed(4)}\n`;
    ctx += `F2-only: ${cs.only2Count}h BI=${cs.only2BI.toFixed(4)}\n`;
    for (const [k,v] of Object.entries(cs.only2Labels)) ctx += `  ${k}:${v.c}/${v.bi.toFixed(4)}\n`;
  }
  return ctx;
}

/* ── Tres Engine ── */
async function queryTres(messages, dataContext) {
  const systemPrompt = `You are an expert forensic ledger analyst. The user uploaded CSV ledger files. Here is the pre-processed data summary:

${dataContext}

FORMAT NOTE: Monthly data is: Month|Txns|MonthlyBI|CumulativeBI|LastRunningBalance
Directions/Labels format: name:count_txns/total_BI

RULES:
- Use ONLY numbers from the data. Never fabricate.
- Be specific: cite dates, amounts, hashes.
- Use markdown tables for structured output. **Bold** key figures.
- Think step by step.
- For running balance questions, use the RB sign changes data.
- For comparison questions, use the CROSS-FILE section.
- Format crypto to 4-8 decimal places.
- Keep answers focused and actionable.`;

  const apiMsgs = messages.map(m => ({ role: m.role === "ai" ? "assistant" : "user", content: m.text }));

  const response = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-4-20250514", max_tokens: 4096, system: systemPrompt, messages: apiMsgs })
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => "Unknown error");
    throw new Error(`API ${response.status}: ${errText.slice(0, 200)}`);
  }
  const data = await response.json();
  return data.content.filter(i => i.type === "text").map(i => i.text).join("\n") || "No response.";
}

/* ── Markdown Renderer ── */
function MdRender({ text }) {
  const lines = text.split("\n"), els = []; let tRows = [], inT = false;
  const flush = () => { if (tRows.length > 0) {
    const hdr = tRows[0], body = tRows.slice(2);
    els.push(<div key={els.length} style={{ overflowX: "auto", margin: "10px 0", border: `1px solid ${T.border}`, borderRadius: T.radius }}>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12, fontFamily: T.mono }}>
        <thead><tr style={{ background: T.bg }}>{hdr.split("|").filter(Boolean).map((c,i) => <th key={i} style={{ padding: "8px 12px", textAlign: "left", borderBottom: `1px solid ${T.border}`, color: T.textSecondary, fontWeight: 600, fontSize: 11, whiteSpace: "nowrap" }}>{c.trim()}</th>)}</tr></thead>
        <tbody>{body.map((row,ri) => <tr key={ri} style={{ borderBottom: `1px solid ${T.borderLight}` }}>{row.split("|").filter(Boolean).map((c,ci) => {
          const v = c.trim(), neg = v.startsWith("(")&&v.endsWith(")"), bold = v.startsWith("**")&&v.endsWith("**");
          return <td key={ci} style={{ padding: "7px 12px", color: neg?T.red:bold?T.text:T.textSecondary, fontWeight: bold?600:400, whiteSpace: "nowrap" }}>{bold?v.slice(2,-2):v}</td>;
        })}</tr>)}</tbody></table></div>);
    tRows = []; } inT = false; };
  for (const line of lines) {
    if (line.startsWith("|")) { inT = true; tRows.push(line); continue; }
    if (inT) flush();
    if (line.startsWith("## ")) els.push(<h2 key={els.length} style={{ fontSize: 15, fontWeight: 700, color: T.text, margin: "14px 0 6px" }}>{line.slice(3)}</h2>);
    else if (line.startsWith("### ")) els.push(<h3 key={els.length} style={{ fontSize: 13, fontWeight: 600, color: T.primary, margin: "12px 0 4px" }}>{line.slice(4)}</h3>);
    else if (line.startsWith("#### ")) els.push(<h4 key={els.length} style={{ fontSize: 12, fontWeight: 600, color: T.orange, margin: "8px 0 4px" }}>{line.slice(5)}</h4>);
    else if (line.startsWith("- ")) { const c = line.slice(2).replace(/\*\*(.+?)\*\*/g, "\u2039$1\u203A");
      els.push(<div key={els.length} style={{ padding: "3px 0 3px 14px", fontSize: 12, color: T.textSecondary, lineHeight: 1.6 }}>
        <span style={{ color: T.primary, marginRight: 8 }}>•</span>{c.split(/\u2039|\u203A/).map((p,i) => i%2===1?<strong key={i} style={{color:T.text}}>{p}</strong>:p)}</div>); }
    else if (line.match(/\*\*(.+?)\*\*/)) { const c = line.replace(/\*\*(.+?)\*\*/g, "\u2039$1\u203A");
      els.push(<p key={els.length} style={{ fontSize: 12, color: T.textSecondary, margin: "4px 0", lineHeight: 1.6 }}>
        {c.split(/\u2039|\u203A/).map((p,i) => i%2===1?<strong key={i} style={{color:T.text}}>{p}</strong>:p)}</p>); }
    else if (line.trim()) els.push(<p key={els.length} style={{ fontSize: 12, color: T.textSecondary, margin: "4px 0", lineHeight: 1.6 }}>{line}</p>);
  }
  if (inT) flush(); return <div>{els}</div>;
}

const fmt = (n,d=8) => { if(n==null)return"\u2014"; const s=Math.abs(n).toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d}); return n<0?`(${s})`:s; };
const fmtI = n => n==null?"\u2014":n.toLocaleString("en-US");
const FC = [{accent:"#5B47E0",bg:"#F5F3FF",tag:"#EDE9FE"},{accent:"#0891B2",bg:"#ECFEFF",tag:"#CFFAFE"},{accent:"#059669",bg:"#ECFDF5",tag:"#D1FAE5"},{accent:"#D97706",bg:"#FFFBEB",tag:"#FEF3C7"},{accent:"#DC2626",bg:"#FEF2F2",tag:"#FEE2E2"}];

/* ── UI Components ── */
function DropZone({onFiles}) {
  const [drag,setDrag]=useState(false); const ref=useRef();
  return <div onClick={()=>ref.current?.click()} onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)}
    onDrop={e=>{e.preventDefault();setDrag(false);const f=Array.from(e.dataTransfer.files).filter(f=>f.name.endsWith(".csv"));if(f.length)onFiles(f)}}
    style={{border:`2px dashed ${drag?T.primary:T.border}`,borderRadius:T.radiusLg,padding:"36px 32px",textAlign:"center",cursor:"pointer",background:drag?T.primaryLight:T.white}}>
    <input ref={ref} type="file" accept=".csv" multiple onChange={e=>{const f=Array.from(e.target.files).filter(f=>f.name.endsWith(".csv"));if(f.length)onFiles(f)}} style={{display:"none"}}/>
    <div style={{fontSize:28,marginBottom:8}}>📁</div>
    <div style={{fontSize:14,fontWeight:600,color:T.text}}>Drop CSV files here or click to browse</div>
    <div style={{fontSize:12,color:T.textMuted,marginTop:4}}>Upload one or multiple files</div></div>;
}
function Chip({name,color,onRemove}) { return <span style={{display:"inline-flex",alignItems:"center",gap:6,background:color.tag,color:color.accent,padding:"4px 12px",borderRadius:16,fontSize:12,fontFamily:T.mono,fontWeight:600}}>{name}<span onClick={e=>{e.stopPropagation();onRemove()}} style={{cursor:"pointer",opacity:0.6,fontSize:14,lineHeight:1}}>×</span></span>; }
function Sel({label,value,options,onChange}) { return <div style={{display:"flex",flexDirection:"column",gap:3,minWidth:0,flex:"1 1 180px",maxWidth:340}}>
  <label style={{fontSize:11,fontWeight:600,color:T.textMuted,textTransform:"uppercase",letterSpacing:0.5}}>{label}</label>
  <select value={value} onChange={e=>onChange(e.target.value)} style={{background:T.white,color:T.text,border:`1px solid ${T.border}`,borderRadius:T.radius,padding:"7px 28px 7px 10px",fontSize:12,fontWeight:500,cursor:"pointer",outline:"none",appearance:"none",backgroundImage:`url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 12 12'%3E%3Cpath fill='%239CA3AF' d='M6 8L1 3h10z'/%3E%3C/svg%3E")`,backgroundRepeat:"no-repeat",backgroundPosition:"right 8px center"}}>
    {options.map(o=><option key={o} value={o}>{o==="All"?`All (${options.length-1})`:o}</option>)}</select></div>; }
function Filt({result,wallet,setWallet,token,setToken,color,count}) { return <div style={{display:"flex",gap:10,alignItems:"flex-end",flexWrap:"wrap",padding:"10px 14px",background:T.bg,borderRadius:T.radius,border:`1px solid ${T.borderLight}`}}>
  <Sel label="Wallet" value={wallet} options={["All",...result.wallets]} onChange={setWallet}/>
  <Sel label="Token" value={token} options={["All",...result.tokens]} onChange={setToken}/>
  <div style={{fontSize:11,color:T.textMuted,paddingBottom:8}}><span style={{color:color.accent,fontWeight:600}}>{fmtI(count)}</span> / {fmtI(result.totalRows)}</div></div>; }

function DTable({months}) {
  return <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
    <thead><tr style={{background:T.bg}}>{["Month","# Txns","Monthly Impact","Cumulative Balance","Running Balance"].map(h=><th key={h} style={{padding:"10px 16px",textAlign:h==="Month"?"left":"right",color:T.textSecondary,fontWeight:600,fontSize:11,textTransform:"uppercase",borderBottom:`2px solid ${T.border}`}}>{h}</th>)}</tr></thead>
    <tbody>{months.length===0&&<tr><td colSpan={5} style={{padding:32,textAlign:"center",color:T.textMuted}}>No data</td></tr>}
    {months.map(r=><tr key={r.key} style={{borderBottom:`1px solid ${T.borderLight}`}}>
      <td style={{padding:"9px 16px",fontWeight:600,color:T.text}}>{r.key}</td>
      <td style={{padding:"9px 16px",textAlign:"right",color:T.textSecondary}}>{fmtI(r.txns)}</td>
      <td style={{padding:"9px 16px",textAlign:"right",color:r.monthlyImpact<0?T.red:T.green,fontFamily:T.mono,fontSize:12}}>{fmt(r.monthlyImpact)}</td>
      <td style={{padding:"9px 16px",textAlign:"right",fontWeight:600,color:r.cumulative<0?T.red:T.green,fontFamily:T.mono,fontSize:12}}>{fmt(r.cumulative)}</td>
      <td style={{padding:"9px 16px",textAlign:"right",color:T.textMuted,fontFamily:T.mono,fontSize:12}}>{fmt(r.lastRB)}</td>
    </tr>)}</tbody></table></div>;
}

function CTable({results,filters}) {
  const comp=results.map((r,i)=>computeMonthly(r.rawData,(filters[i]||{}).wallet,(filters[i]||{}).token));
  const allM=[...new Set(comp.flatMap(c=>c.months.map(m=>m.key)))].sort();
  const maps=comp.map(c=>Object.fromEntries(c.months.map(m=>[m.key,m])));
  return <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}>
    <thead><tr style={{background:T.bg}}>
      <th rowSpan={2} style={{padding:"10px 12px",textAlign:"left",fontWeight:600,color:T.textSecondary,borderBottom:`2px solid ${T.border}`,fontSize:11,position:"sticky",left:0,background:T.bg,zIndex:2}}>Month</th>
      {results.map((r,i)=><th key={i} colSpan={3} style={{padding:"8px 12px",textAlign:"center",fontWeight:600,color:FC[i%5].accent,borderBottom:"none",fontSize:12}}>{r.name.replace(/\.csv$/i,"")}</th>)}
      {results.length>1&&<th colSpan={2} style={{padding:"8px 12px",textAlign:"center",fontWeight:600,color:T.red,borderBottom:"none",fontSize:11}}>Diff</th>}
    </tr><tr style={{background:T.bg}}>
      {results.map((_,i)=>["Txns","Monthly","Cumul."].map(h=><th key={`${i}${h}`} style={{padding:"6px 12px",textAlign:"right",fontSize:10,fontWeight:600,color:T.textMuted,borderBottom:`2px solid ${T.border}`,textTransform:"uppercase"}}>{h}</th>))}
      {results.length>1&&["Monthly","Cumul."].map(h=><th key={h} style={{padding:"6px 12px",textAlign:"right",fontSize:10,fontWeight:600,color:T.textMuted,borderBottom:`2px solid ${T.border}`,textTransform:"uppercase"}}>{h}</th>)}
    </tr></thead>
    <tbody>{allM.map((mo,mi)=>{const vs=maps.map(m=>m[mo]||null);const md=results.length>1&&vs[0]&&vs[1]?vs[0].monthlyImpact-vs[1].monthlyImpact:null;const cd=results.length>1&&vs[0]&&vs[1]?vs[0].cumulative-vs[1].cumulative:null;
      return <tr key={mo} style={{borderBottom:`1px solid ${T.borderLight}`}}>
        <td style={{padding:"8px 12px",fontWeight:600,color:T.text,position:"sticky",left:0,background:T.white,zIndex:1}}>{mo}</td>
        {vs.map((v,i)=>v?<><td key={`${i}t`} style={{padding:"8px 12px",textAlign:"right",color:T.textSecondary}}>{fmtI(v.txns)}</td><td key={`${i}m`} style={{padding:"8px 12px",textAlign:"right",color:v.monthlyImpact<0?T.red:T.green,fontFamily:T.mono}}>{fmt(v.monthlyImpact)}</td><td key={`${i}c`} style={{padding:"8px 12px",textAlign:"right",fontWeight:600,color:v.cumulative<0?T.red:T.green,fontFamily:T.mono}}>{fmt(v.cumulative)}</td></>:<><td key={`${i}t`} style={{padding:"8px 12px",textAlign:"right",color:T.textMuted}}>{"\u2014"}</td><td key={`${i}m`} style={{padding:"8px 12px",textAlign:"right",color:T.textMuted}}>{"\u2014"}</td><td key={`${i}c`} style={{padding:"8px 12px",textAlign:"right",color:T.textMuted}}>{"\u2014"}</td></>)}
        {results.length>1&&<><td style={{padding:"8px 12px",textAlign:"right",fontWeight:600,fontFamily:T.mono,color:md==null?T.textMuted:md<-0.000001?T.red:md>0.000001?T.green:T.textMuted}}>{md!=null?fmt(md):"\u2014"}</td><td style={{padding:"8px 12px",textAlign:"right",fontWeight:600,fontFamily:T.mono,color:cd==null?T.textMuted:cd<-0.000001?T.red:cd>0.000001?T.green:T.textMuted}}>{cd!=null?fmt(cd):"\u2014"}</td></>}
      </tr>})}</tbody></table></div>;
}

/* ── Chat ── */
function Chat({results,crossStats}) {
  const [msgs,setMsgs]=useState([{role:"ai",text:"Tres is ready with full access to your ledger data. Ask me anything:\n\n- \"When did the running balance first go negative?\"\n- \"Compare both files for July 2025\"\n- \"Which month had the largest outflow?\"\n- \"What caused the biggest variance between the files?\""}]);
  const [input,setInput]=useState(""); const [busy,setBusy]=useState(false);
  const btm=useRef(),inp=useRef();
  useEffect(()=>{btm.current?.scrollIntoView({behavior:"smooth"})},[msgs]);
  const send=async()=>{if(!input.trim()||busy)return;const q=input.trim();const nm=[...msgs,{role:"user",text:q}];setMsgs(nm);setInput("");setBusy(true);
    try{const ctx=buildDataContext(results,crossStats);const reply=await queryTres(nm.slice(-6),ctx);setMsgs(p=>[...p,{role:"ai",text:reply}]);}
    catch(e){setMsgs(p=>[...p,{role:"ai",text:`**Error:** ${e.message}`}]);}
    setBusy(false);inp.current?.focus();};

  return <div style={{display:"flex",flexDirection:"column",height:"100%"}}>
    <div style={{flex:1,overflowY:"auto",padding:16,display:"flex",flexDirection:"column",gap:10}}>
      {msgs.map((m,i)=><div key={i} style={{alignSelf:m.role==="user"?"flex-end":"flex-start",maxWidth:"95%"}}>
        {m.role==="user"?<div style={{background:T.primary,color:"#fff",padding:"8px 14px",borderRadius:"14px 14px 4px 14px",fontSize:13,lineHeight:1.5}}>{m.text}</div>
        :<div style={{background:T.white,padding:"12px 16px",borderRadius:"14px 14px 14px 4px",border:`1px solid ${T.border}`}}><MdRender text={m.text}/></div>}
      </div>)}
      {busy&&<div style={{alignSelf:"flex-start",padding:"10px 16px",background:T.primaryLight,borderRadius:12,display:"flex",alignItems:"center",gap:10}}>
        <div style={{display:"flex",gap:4}}>{[0,1,2].map(i=><div key={i} style={{width:6,height:6,borderRadius:3,background:T.primary,animation:`pulse 1.2s ${i*0.2}s infinite`}}/>)}</div>
        <span style={{color:T.primary,fontSize:12}}>Tres is analyzing your data...</span></div>}
      <div ref={btm}/></div>
    <div style={{padding:"10px 14px",borderTop:`1px solid ${T.border}`,display:"flex",gap:8,background:T.white}}>
      <input ref={inp} value={input} onChange={e=>setInput(e.target.value)} onKeyDown={e=>e.key==="Enter"&&!e.shiftKey&&send()}
        placeholder={results.length?"Ask Tres about your data...":"Upload files first..."} disabled={!results.length||busy}
        style={{flex:1,background:T.bg,border:`1px solid ${T.border}`,borderRadius:T.radius,padding:"9px 12px",color:T.text,fontSize:13,outline:"none"}}/>
      <button onClick={send} disabled={!input.trim()||busy||!results.length}
        style={{background:input.trim()&&!busy?T.primary:"#E5E7EB",color:input.trim()&&!busy?"#fff":T.textMuted,border:"none",borderRadius:T.radius,padding:"9px 18px",fontWeight:600,fontSize:13,cursor:input.trim()&&!busy?"pointer":"default"}}>{busy?"...":"Send"}</button>
    </div></div>;
}

function SideIcon({icon,label,active,onClick}) { return <div onClick={onClick} style={{display:"flex",flexDirection:"column",alignItems:"center",gap:2,padding:"10px 4px",cursor:"pointer",borderLeft:active?`3px solid ${T.primary}`:"3px solid transparent",background:active?T.primaryLight:"transparent"}}>
  <span style={{fontSize:18}}>{icon}</span><span style={{fontSize:9,fontWeight:active?600:500,color:active?T.primary:T.textMuted}}>{label}</span></div>; }

/* ── App ── */
export default function App() {
  injectFont();
  const [results,setResults]=useState([]); const [filters,setFilters]=useState([]);
  const [loading,setLoading]=useState(false); const [tab,setTab]=useState("ledger"); const [view,setView]=useState("individual");
  const [crossStats,setCrossStats]=useState(null);

  const handleFiles=useCallback(async(files)=>{setLoading(true);const nr=[],nf=[];
    for(const file of files){nr.push(processFile(file.name,parseCSV(await file.text())));nf.push({wallet:"All",token:"All"});}
    setResults(prev=>{
      const next=[...prev,...nr];
      // Pre-compute cross-file stats if we now have 2+ files
      if(next.length>=2 && next[0].stats && next[1].stats) setCrossStats(computeCrossFileStats(next[0].stats,next[1].stats));
      return next;
    });
    setFilters(p=>[...p,...nf]);setLoading(false);
    if(files.length>1||results.length>0)setView("comparison");},[results]);

  const rm=i=>{setResults(p=>{const n=p.filter((_,j)=>j!==i);if(n.length>=2&&n[0].stats&&n[1].stats)setCrossStats(computeCrossFileStats(n[0].stats,n[1].stats));else setCrossStats(null);return n});setFilters(p=>p.filter((_,j)=>j!==i))};
  const clear=()=>{setResults([]);setFilters([]);setView("individual");setCrossStats(null)};
  const uf=(i,k,v)=>setFilters(p=>p.map((f,j)=>j===i?{...f,[k]:v}:f));

  return <div style={{display:"flex",minHeight:"100vh",background:T.bg,fontFamily:T.font}}>
    <style>{`@keyframes pulse{0%,100%{opacity:1}50%{opacity:0.3}}`}</style>
    <div style={{width:64,background:T.white,borderRight:`1px solid ${T.border}`,display:"flex",flexDirection:"column",alignItems:"center",paddingTop:12,flexShrink:0}}>
      <div style={{width:36,height:36,background:T.primary,borderRadius:10,display:"flex",alignItems:"center",justifyContent:"center",marginBottom:16}}><span style={{color:"#fff",fontSize:16,fontWeight:700}}>L</span></div>
      <SideIcon icon="📊" label="Ledger" active={tab==="ledger"} onClick={()=>setTab("ledger")}/>
      <SideIcon icon="🔍" label="Analysis" active={tab==="analysis"} onClick={()=>setTab("analysis")}/>
    </div>
    <div style={{flex:1,display:"flex",flexDirection:"column",minWidth:0}}>
      <div style={{background:T.white,borderBottom:`1px solid ${T.border}`,padding:"14px 24px",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
        <div><h1 style={{fontSize:18,fontWeight:700,color:T.text,margin:0}}>Ledger Balance Analyzer</h1>
          <p style={{fontSize:12,color:T.textMuted,margin:"2px 0 0"}}>Upload, filter, analyze & compare with Tres</p></div>
        {results.length>0&&<div style={{display:"flex",alignItems:"center",gap:6}}>
          <span style={{fontSize:11,color:T.textMuted}}>{results.length} file{results.length!==1?"s":""}</span>
          <button onClick={clear} style={{background:T.bg,border:`1px solid ${T.border}`,borderRadius:T.radius,padding:"5px 12px",fontSize:11,color:T.textSecondary,cursor:"pointer",fontWeight:500}}>Clear</button></div>}
      </div>
      <div style={{flex:1,overflowY:"auto",padding:"20px 24px"}}>
        <DropZone onFiles={handleFiles}/>
        {loading&&<div style={{textAlign:"center",padding:24,color:T.primary,fontSize:13}}>Processing...</div>}
        {results.length>0&&<>
          <div style={{display:"flex",flexWrap:"wrap",gap:8,margin:"14px 0"}}>{results.map((r,i)=><Chip key={i} name={r.name} color={FC[i%5]} onRemove={()=>rm(i)}/>)}</div>
          {tab==="ledger"&&<>
            <div style={{display:"flex",gap:0,marginBottom:16,borderBottom:`1px solid ${T.border}`}}>
              {results.length>1&&[["individual","Individual"],["comparison","Comparison"]].map(([k,l])=>
                <button key={k} onClick={()=>setView(k)} style={{padding:"8px 20px",border:"none",borderBottom:view===k?`2px solid ${T.primary}`:"2px solid transparent",background:"transparent",cursor:"pointer",fontSize:13,fontWeight:view===k?600:400,color:view===k?T.primary:T.textSecondary}}>{l}</button>)}</div>
            {view==="individual"?results.filter(r=>!r.error).map((r,i)=>{const fl=filters[i]||{wallet:"All",token:"All"};const{months,filteredCount}=computeMonthly(r.rawData,fl.wallet,fl.token);const c=FC[i%5];
              return <div key={i} style={{marginBottom:20,borderRadius:T.radiusLg,overflow:"hidden",border:`1px solid ${T.border}`,background:T.white}}>
                <div style={{padding:"12px 16px",background:c.bg,display:"flex",justifyContent:"space-between",alignItems:"center",borderBottom:`1px solid ${T.border}`}}>
                  <span style={{fontWeight:600,color:c.accent,fontSize:13}}>{r.name}</span>
                  <span style={{color:T.textMuted,fontSize:11}}>{fmtI(filteredCount)} filtered · {months.length} months</span></div>
                <div style={{padding:"10px 14px",borderBottom:`1px solid ${T.borderLight}`}}>
                  <Filt result={r} wallet={fl.wallet} setWallet={v=>uf(i,"wallet",v)} token={fl.token} setToken={v=>uf(i,"token",v)} color={c} count={filteredCount}/></div>
                <DTable months={months}/></div>;})
            :<div style={{borderRadius:T.radiusLg,overflow:"hidden",border:`1px solid ${T.border}`,background:T.white}}>
              <div style={{padding:"12px 16px",borderBottom:`1px solid ${T.border}`}}><span style={{fontWeight:600,color:T.text,fontSize:13}}>Monthly Comparison</span></div>
              <div style={{padding:"10px 14px",display:"flex",flexDirection:"column",gap:10,borderBottom:`1px solid ${T.borderLight}`}}>
                {results.filter(r=>!r.error).map((r,i)=>{const fl=filters[i]||{wallet:"All",token:"All"};const c=FC[i%5];const{filteredCount}=computeMonthly(r.rawData,fl.wallet,fl.token);
                  return <div key={i}><div style={{fontSize:11,fontWeight:600,color:c.accent,marginBottom:4,display:"flex",alignItems:"center",gap:6}}>
                    <span style={{width:8,height:8,borderRadius:2,background:c.accent,display:"inline-block"}}/>{r.name}</div>
                    <Filt result={r} wallet={fl.wallet} setWallet={v=>uf(i,"wallet",v)} token={fl.token} setToken={v=>uf(i,"token",v)} color={c} count={filteredCount}/></div>})}</div>
              <CTable results={results.filter(r=>!r.error)} filters={filters}/></div>}
          </>}
          {tab==="analysis"&&<div style={{borderRadius:T.radiusLg,overflow:"hidden",border:`1px solid ${T.border}`,background:T.white,height:"calc(100vh - 280px)",minHeight:450}}>
            <div style={{padding:"12px 16px",borderBottom:`1px solid ${T.border}`,display:"flex",alignItems:"center",gap:8}}>
              <span style={{fontSize:16}}>🔍</span><span style={{fontWeight:600,color:T.primary,fontSize:13}}>Tres Forensic Analyst</span>
              <span style={{background:T.greenBg,color:T.greenText,padding:"2px 8px",borderRadius:10,fontSize:10,fontWeight:600}}>ONLINE</span>
              <span style={{color:T.textMuted,fontSize:11,marginLeft:"auto"}}>{results.length} file{results.length!==1?"s":""}</span></div>
            <Chat results={results} crossStats={crossStats}/></div>}
        </>}
      </div>
    </div>
  </div>;
}
