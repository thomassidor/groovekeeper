// CSS for the directions page. Colours are never written here: every colour is
// a variable set from scripts/directions/data.mjs.

// The main-window mock-up: structure shared by the three directions.
export const mockCss = `
.mock{width:1280px;height:800px;display:grid;grid-template-columns:minmax(0,1fr) 344px;grid-template-rows:52px minmax(0,1fr) 236px;gap:var(--pad);padding:var(--pad);background:var(--g-base);color:var(--text);font:400 12.5px/1.4 var(--f-ui);overflow:hidden;text-align:left;transform-origin:0 0;transform:scale(var(--s,1))}
.mock *{box-sizing:border-box;margin:0;padding:0}
.mock svg{display:block;flex:none}
.mock ol{list-style:none}
.mock i{font-style:normal}
.mock .num{font-family:var(--f-num);font-variant-numeric:tabular-nums}
.mock .cap{font-size:11px;color:var(--muted);white-space:nowrap}
.mock .sign{color:var(--text)}
.mock .sign-reverted{color:var(--muted)}
.mock .pulse{animation:gk-pulse 1.8s ease-in-out infinite}
@keyframes gk-pulse{50%{opacity:.5}}
@media (prefers-reduced-motion:reduce){.mock .pulse{animation:none}}

.m-top{grid-column:1/3;display:flex;align-items:center;gap:20px;padding:0 14px 0 12px;background:var(--g-panel);border-bottom:1px solid var(--line)}
.m-brand{display:flex;align-items:center;gap:9px;width:calc(var(--head) - 32px);flex:none}
.m-proj{font:var(--w-display) 16px/1 var(--f-display);white-space:nowrap}
.m-transport{display:flex;gap:4px}
.tbtn{width:30px;height:30px;display:grid;place-items:center;border:1px solid var(--outline);border-radius:var(--r);color:var(--text)}
.tbtn.is-on{background:var(--text);color:var(--g-base);border-color:var(--text)}
.m-pos,.m-meta{display:flex;flex-direction:column;gap:3px}
.mock .big{font-size:17px;line-height:1;font-weight:var(--w-num)}
.m-meta .num{font-size:12.5px;line-height:17px}
.m-loud{display:grid;grid-template-columns:auto auto;gap:5px 10px;align-items:center}
.m-loud .num{font-size:12px;line-height:1}
.m-loud .peak{color:var(--muted)}
.m-stages{margin-left:auto;display:flex;align-items:stretch}
.stage{display:grid;grid-template-columns:14px auto;column-gap:7px;align-content:center;align-items:center;padding:0 12px}
.stage-sign{grid-row:1/3}
.stage-name{font-weight:600;font-size:12.5px;line-height:1.25;white-space:nowrap}
.stage-note{grid-column:2;font-size:11px;line-height:1.25;color:var(--muted);white-space:nowrap}
.stage.is-now .stage-note{color:var(--text)}
.stage.is-todo .stage-name{color:var(--muted)}

.m-tl{display:grid;grid-template-columns:var(--head) minmax(0,1fr);background:var(--g-sunken);overflow:hidden;min-height:0}
.tl-head{background:var(--g-panel);border-right:1px solid var(--line)}
.tl-corner{height:var(--ruler);display:flex;flex-direction:column;justify-content:space-between;padding:6px 8px 3px 10px;border-bottom:1px solid var(--line)}
.follow{display:flex;align-items:center;gap:7px;font-size:11.5px;line-height:1}
.follow i{width:24px;height:13px;border-radius:7px;background:var(--text);position:relative}
.follow i::after{content:"";position:absolute;right:2px;top:2px;width:9px;height:9px;border-radius:50%;background:var(--g-base)}
.cols{display:flex;justify-content:flex-end;gap:5px;font-size:11px;line-height:1.2;color:var(--muted)}
.cols span:first-child{width:41px;text-align:center}
.cols span:last-child{width:34px;text-align:center}
.tl-rows{position:relative}
.tl-gutter{position:absolute;left:0;top:0}
.tr{position:relative;height:var(--row);display:flex;align-items:center;gap:5px;padding:0 8px 0 calc(var(--gutter) + 3px);border-bottom:1px solid color-mix(in srgb,var(--line) 55%,var(--g-panel))}
.tr-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.tr.is-bus .tr-name{font-weight:600}
.tr-kind{font-size:11px;color:var(--muted);flex:none}
.tr-btn,.tr-lock,.tr-state{flex:none}
.cols span{white-space:nowrap}
.tr-state{display:flex}
.tr-sp{flex:1}
.tr-btn{width:18px;height:18px;display:grid;place-items:center;border:1px solid var(--outline);border-radius:var(--r-s);font:11px/1 var(--f-num);color:var(--muted)}
.tr-lock{width:30px;height:14px;border:1px solid var(--outline);border-radius:8px;position:relative;display:flex;align-items:center;margin-left:4px}
.tr-lock i{position:absolute;left:2px;top:2px;width:8px;height:8px;border-radius:50%;background:var(--outline)}
.tr-lock.is-on{background:var(--text);border-color:var(--text);color:var(--g-base)}
.tr-lock.is-on i{left:auto;right:2px;background:var(--g-base)}
.tr-lock.is-on svg{margin-left:4px}
.tr-lock.is-none{visibility:hidden}
.tr.is-locked .tr-name{color:var(--muted)}
.tr.is-now{background:var(--g-raised)}
.tl-lanes .sec{font:600 12px var(--f-ui);fill:var(--text)}
.tl-lanes .bar{font:11px var(--f-num);fill:var(--muted)}
.tl-lanes .meas{font:600 11px var(--f-ui);fill:var(--signal)}

.m-detail{background:var(--g-panel);border-top:1px solid var(--line);padding:10px 14px 12px;display:flex;flex-direction:column;gap:8px;min-height:0}
.dt-head{display:flex;align-items:baseline;gap:10px}
.dt-title{font:var(--w-display) 16px/1.15 var(--f-display)}
.dt-now{margin-left:auto;display:flex;align-items:center;gap:7px;color:var(--signal);font-size:12px;font-weight:600;align-self:center}
.dt-body{display:flex;gap:10px;flex:1;min-height:0}
.card{position:relative;background:var(--g-raised);border-radius:var(--r);padding:8px 10px;display:flex;flex-direction:column;gap:5px;flex:1 1 0;min-width:0}
.card.is-now,.card.is-wide{flex:none}
.card-head{display:flex;align-items:baseline;gap:7px;margin-bottom:1px}
.card-title{font-weight:600;font-size:13px;white-space:nowrap}
.card-n{color:var(--muted);font-size:11px}
.graph{background:var(--g-sunken);border-radius:var(--r-s)}
.graph text{font:11px var(--f-num);fill:var(--muted)}
.graph .tag{fill:var(--signal);font-weight:700}
.kv{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:12px;white-space:nowrap}
.kv>span:first-child{color:var(--muted)}
.kv s{color:var(--muted);margin-right:5px}
.chip{display:inline-block;width:8px;height:8px;margin-right:6px;border-radius:2px}
.card .meter{margin-top:2px}

.m-agent{grid-column:2;grid-row:2/4;background:var(--g-panel);border-left:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
.ag-brief{padding:12px 14px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:4px}
.ag-brief h3{font:var(--w-display) 14px/1.2 var(--f-display)}
.ag-brief p{font-size:13px}
.ag-brief .cap{white-space:normal}
.ag-stream{flex:1;min-height:0;padding:12px 14px;display:flex;flex-direction:column;gap:10px;justify-content:flex-end;overflow:hidden}
.act{position:relative;display:flex;flex-direction:column;gap:4px;padding:9px 10px;background:var(--g-raised);border-radius:var(--r)}
.act-head{display:flex;align-items:center;gap:7px}
.act-state{font-weight:600;font-size:12px;white-space:nowrap}
.act-what{color:var(--muted);font-size:12px;white-space:nowrap}
.act-time{margin-left:auto;font-size:11px;color:var(--muted)}
.act-reason{font-size:12.5px}
.act-meas{font-size:11.5px;color:var(--muted)}
.act-links{display:flex;gap:14px;font-size:12px}
.link{text-decoration:underline;text-underline-offset:3px}
.act.is-now .act-state{color:var(--signal)}
.act.is-reverted .act-reason{color:var(--muted)}
.msg{align-self:flex-end;max-width:88%;display:flex;flex-direction:column;gap:5px;align-items:flex-start;padding:8px 10px;border:1px solid var(--outline);border-radius:var(--r);font-size:12.5px}
.ctx{font-size:11px;padding:1px 6px;background:var(--g-raised);border-radius:var(--r-s);color:var(--text)}
.ag-foot{padding:10px 14px 14px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:9px}
.ag-status{font-size:11px;color:var(--muted)}
.input{min-height:54px;border:1px solid var(--outline);border-radius:var(--r);padding:8px 10px;color:var(--muted);background:var(--g-sunken)}
.btns{display:flex;gap:8px}
.btn{flex:1;height:34px;display:flex;align-items:center;justify-content:center;gap:8px;border-radius:var(--r);font-weight:600;font-size:13px}
.btn.is-stop{background:var(--text);color:var(--g-base)}
.btn.is-off{border:1px dashed var(--outline);color:var(--muted)}
`;

// What makes each direction look like itself.
export const skinCss = `
/* A · Lacquer: hairlines, a serif for names, the bright line */
.dir-a{--r:2px;--r-s:2px;--f-display:'Fraunces',serif;--f-ui:'Hanken Grotesk',sans-serif;--f-num:'Hanken Grotesk',sans-serif;--w-display:500;--w-num:500}
.dir-a .stage{padding:0 14px;box-shadow:inset 0 -2px 0 var(--line)}
.dir-a .stage.is-kept{box-shadow:inset 0 -2px 0 var(--text)}
.dir-a .stage.is-now{box-shadow:inset 0 -2px 0 var(--signal)}
.dir-a .stage-name{font:500 14px/1.2 var(--f-display)}
.dir-a .tl-lanes .sec{font:500 13px var(--f-display)}
.dir-a .tr.is-now{box-shadow:inset 0 -2px 0 var(--signal)}
.dir-a .card{background:none;border-radius:0;padding:2px 14px 0;border-left:1px solid var(--line)}
.dir-a .card:first-child{padding-left:0;border-left:0}
.dir-a .card.is-now{box-shadow:inset 0 2px 0 var(--signal);padding-top:8px;margin-top:-6px}
.dir-a .card.is-now:first-child{padding-left:0}
.dir-a .card-title{font:500 14px/1.2 var(--f-display)}
.dir-a .act{background:none;border-radius:0;padding:10px 0 0;border-top:1px solid var(--line)}
.dir-a .act.is-now{border-top:2px solid var(--signal)}
.dir-a .ag-stream{gap:12px}

/* B · Offbeat: squares, a grid, labels in capitals, corner brackets */
.dir-b{--r:0px;--r-s:0px;--f-display:'Space Grotesk',sans-serif;--f-ui:'Space Grotesk',sans-serif;--f-num:'Space Mono',monospace;--w-display:600;--w-num:400}
.dir-b .cap,.dir-b .stage-name,.dir-b .tr-kind,.dir-b .follow,.dir-b .dt-now,.dir-b .kv>span:first-child,.dir-b .act-state,.dir-b .ctx,.dir-b .btn,.dir-b .ag-brief h3{font-family:var(--f-num);font-size:11px;letter-spacing:.03em}
.dir-b .ag-brief h3{font-weight:400;color:var(--muted)}
.dir-b .ag-brief .cap{font-family:var(--f-ui);letter-spacing:0}
.dir-b .stage-name,.dir-b .act-state,.dir-b .btn,.dir-b .dt-now{font-weight:700}
.dir-b .mock .big,.dir-b.mock .big{font-size:16px}
.dir-b .m-stages{align-self:center;height:38px}
.dir-b .stage{border:1px solid var(--line);margin-left:-1px;padding:0 11px}
.dir-b .stage.is-now{border-color:var(--outline);background:var(--g-raised);z-index:1}
.dir-b .stage-note{font-family:var(--f-ui)}
.dir-b .tl-lanes .sec{font:700 11px var(--f-num);letter-spacing:.03em}
.dir-b .tl-lanes .meas{font:700 11px var(--f-ui)}
.dir-b .tr-lock,.dir-b .tr-lock i,.dir-b .follow i,.dir-b .follow i::after{border-radius:0}
.dir-b .tr.is-now::before{content:"";position:absolute;left:0;width:9px;height:calc(var(--row) - 3px);border:2px solid var(--signal);border-right:0}
.dir-b .card,.dir-b .act{background:var(--g-panel);border:1px solid var(--line)}
.dir-b .act{padding:7px 10px;gap:3px}
.dir-b .ag-stream{gap:8px}
.dir-b .card.is-now,.dir-b .act.is-now{border-color:var(--outline);background:var(--g-raised)}
.dir-b .card.is-now::before,.dir-b .act.is-now::before,.dir-b .card.is-now::after,.dir-b .act.is-now::after{content:"";position:absolute;width:10px;height:10px;border:2px solid var(--signal)}
.dir-b .card.is-now::before,.dir-b .act.is-now::before{left:-1px;top:-1px;border-right:0;border-bottom:0}
.dir-b .card.is-now::after,.dir-b .act.is-now::after{right:-1px;bottom:-1px;border-left:0;border-top:0}
.dir-b .card-title{font-weight:600}
.dir-b .chip{border-radius:0}

/* C · Keeper: separate rounded panels, lines that run together */
.dir-c{--r:10px;--r-s:6px;--f-display:'Atkinson Hyperlegible Next',sans-serif;--f-ui:'Atkinson Hyperlegible Next',sans-serif;--f-num:'Atkinson Hyperlegible Mono',monospace;--w-display:600;--w-num:500}
.dir-c .m-top,.dir-c .m-tl,.dir-c .m-detail,.dir-c .m-agent{border:0;border-radius:12px}
.dir-c .tl-head{border-right:0}
.dir-c .tbtn,.dir-c .tr-btn{border-radius:50%}
.dir-c .m-stages{align-items:center;gap:6px}
.dir-c .stage{height:32px;display:flex;gap:7px;padding:0 12px;background:var(--g-raised);border-radius:16px}
.dir-c .stage-note{display:none}
.dir-c .stage.is-now .stage-note{display:inline}
.dir-c .stage.is-now,.dir-c .card.is-now,.dir-c .act.is-now{box-shadow:0 0 0 2px var(--signal)}
.dir-c .tl-lanes .sec{font:600 12px var(--f-ui)}
.dir-c .tr{border-bottom-color:transparent}
.dir-c .tr.is-now{border-radius:8px 0 0 8px;box-shadow:inset 2px 0 0 var(--signal),inset 0 2px 0 var(--signal),inset 0 -2px 0 var(--signal)}
.dir-c .msg{border:0;background:var(--g-raised);border-radius:14px 14px 4px 14px}
.dir-c .ctx{background:var(--g-panel);border-radius:9px;padding:1px 8px}
.dir-c .btn{border-radius:17px}
.dir-c .input{border-radius:12px}
.dir-c .num{letter-spacing:-.01em}
`;

// The page around the mock-ups.
export const pageCss = `
*{box-sizing:border-box}
html{background:var(--p-ground);color:var(--p-text);-webkit-text-size-adjust:100%}
body{margin:0;font:400 16px/1.55 'Inter',sans-serif;background:var(--p-ground)}
h1,h2,h3,p,ul,ol,figure{margin:0}
a{color:inherit;text-underline-offset:3px}
code{font:inherit;color:var(--p-text)}
a:focus-visible{outline:2px solid currentColor;outline-offset:3px}
.wrap{max-width:1180px;margin:0 auto;padding:0 32px}
.kicker{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--p-muted)}

.pg-head{padding:56px 0 40px}
.pg-head h1{font-size:40px;line-height:1.1;font-weight:650;letter-spacing:-.02em;margin:10px 0 14px;text-wrap:balance}
.lead{font-size:19px;line-height:1.5;max-width:62ch;color:var(--p-text)}
.lead+.lead{margin-top:10px;color:var(--p-muted);font-size:16px}
.trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-top:36px}
.trio a{display:flex;flex-direction:column;gap:10px;padding:20px;border-radius:10px;text-decoration:none;border:1px solid var(--p-line)}
.trio a:hover{border-color:var(--p-outline)}
.trio .t-mark{display:flex;align-items:center;gap:14px}
.trio .t-k{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.trio .t-name{font:var(--w-display) 24px/1.1 var(--f-display);color:var(--text)}
.trio .t-idea{font:400 14px/1.5 var(--f-ui);color:var(--muted)}
.trio a{background:var(--g-panel)}
.rules{margin-top:40px;padding-top:28px;border-top:1px solid var(--p-line);display:grid;grid-template-columns:220px minmax(0,1fr);gap:24px}
.rules h2{font-size:15px;font-weight:650}
.rules ul{padding:0;list-style:none;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 32px;font-size:14.5px;color:var(--p-muted)}
.rules li b{color:var(--p-text);font-weight:600}

.dir{background:var(--g-base);color:var(--text);padding:64px 0 72px;border-top:1px solid var(--line);font-family:var(--f-ui)}
.dir-k{font:400 13px/1.4 var(--f-ui);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.dir-name{font:var(--w-display) 56px/1.05 var(--f-display);letter-spacing:-.02em;margin:6px 0 18px}
.dir-idea{font:400 24px/1.4 var(--f-display);max-width:38ch;text-wrap:pretty}
.dir-a .dir-idea{font-weight:400}
.dir-mood{margin-top:14px;max-width:64ch;color:var(--muted);font-size:16px}
.blocks{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);gap:20px;margin-top:40px}
.blk{background:var(--g-panel);border-radius:10px;padding:22px 24px;min-width:0}
.blk h3{font:600 13px/1.3 var(--f-ui);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-bottom:16px}
.blk p.note{font-size:14.5px;color:var(--muted);margin-top:14px;max-width:60ch}

.marks{display:flex;align-items:flex-end;gap:20px;flex-wrap:wrap}
.tile{display:flex;flex-direction:column;align-items:center;gap:8px}
.tile .pad{display:grid;place-items:center;background:var(--g-base);border-radius:8px}
.tile .lab{font:11.5px/1 var(--f-num);color:var(--muted)}
.tile .pad.is-paper{background:var(--p-paper)}
.small-row{display:flex;gap:20px;align-items:flex-end;flex-wrap:wrap;margin-top:22px;padding-top:18px;border-top:1px solid var(--line)}
.wordmark{display:flex;align-items:center;gap:12px;font:var(--w-display) 30px/1 var(--f-display);letter-spacing:-.01em;margin-left:auto}

.sw{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.sw div{display:flex;flex-direction:column;gap:4px;font-size:12.5px;line-height:1.3;min-width:0}
.sw i{display:block;height:36px;border-radius:5px;box-shadow:inset 0 0 0 1px var(--line)}
.sw b{font-weight:600}
.sw span{font:11.5px/1.2 var(--f-num);color:var(--muted)}
.sw-signal{display:flex;align-items:center;gap:14px;margin:16px 0;padding:12px 14px;border-radius:6px;background:var(--signal);color:var(--on-signal);font-size:14.5px;font-weight:600}
.sw-signal span{font:12px var(--f-num);margin-left:auto;font-weight:400}
.status{display:flex;flex-wrap:wrap;gap:8px 18px;margin-top:14px;font-size:13.5px}
.status span{display:inline-flex;align-items:center;gap:7px}
.tk{display:flex;gap:6px;margin-top:16px}
.tk i{flex:1;height:22px;border-radius:3px}
.tk-cap{font-size:12.5px;color:var(--muted);margin-top:8px}

.spec{display:grid;gap:16px}
.spec .fam{font:11.5px/1.2 var(--f-num);color:var(--muted);margin-bottom:4px}
.spec .d{font:var(--w-display) 34px/1.1 var(--f-display);letter-spacing:-.01em}
.spec .u{font:400 15px/1.5 var(--f-ui)}
.spec .n{font:var(--w-num) 15px/1.6 var(--f-num);font-variant-numeric:tabular-nums}
.spec .n span{display:block;text-align:right;width:11ch}
.spec .use{font-size:13px;color:var(--muted);margin-top:4px}
.states{display:flex;flex-wrap:wrap;gap:10px 22px;font-size:13.5px}
.states span{display:inline-flex;align-items:center;gap:8px}
.states .sign{color:var(--text)}
.states .sign-reverted{color:var(--muted)}
.states .is-now{color:var(--signal);font-weight:600}

.mock-h{margin:48px 0 16px}
.mock-h h3{font:var(--w-display) 22px/1.2 var(--f-display)}
.mock-h p{color:var(--muted);font-size:14.5px;margin-top:4px;max-width:80ch}
.mock-wrap{max-width:1280px;height:800px;margin:0 auto;overflow:hidden;box-shadow:0 0 0 1px var(--outline)}
.two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;margin-top:32px}
.two h3{font:600 13px/1.3 var(--f-ui);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-bottom:10px}
.two ul{padding-left:18px;display:grid;gap:8px;font-size:15px}
.shape{margin-top:20px;color:var(--muted);font-size:14.5px;max-width:80ch}

.pg-rec{padding:72px 0 40px;border-top:1px solid var(--p-line)}
.pg-rec h2{font-size:32px;line-height:1.15;font-weight:650;letter-spacing:-.02em;margin:10px 0 18px;max-width:24ch;text-wrap:balance}
.pg-rec p{max-width:66ch;margin-top:12px}
.pg-rec ol,.pg-rec ul{max-width:66ch;padding-left:22px;margin-top:14px;display:grid;gap:8px}
.pg-rec h3{font-size:17px;font-weight:650;margin-top:36px}
.cmp{width:100%;max-width:900px;border-collapse:collapse;margin-top:20px;font-size:14.5px}
.cmp th,.cmp td{text-align:left;padding:9px 14px 9px 0;border-bottom:1px solid var(--p-line);vertical-align:top}
.cmp th{font-weight:600;color:var(--p-muted);font-size:13px}
.cmp td:first-child{color:var(--p-muted);white-space:nowrap}
.cmp-wrap{overflow-x:auto}
.ask{margin-top:36px;padding:22px 24px;border-radius:10px;background:var(--p-card);border:1px solid var(--p-outline);max-width:760px}
.ask p{margin-top:8px}
.ask p:first-child{margin-top:0;font-weight:650;font-size:18px}
.pg-foot{padding:32px 0 64px;color:var(--p-muted);font-size:13.5px}
.pg-foot p{max-width:86ch;margin-top:8px}

@media (max-width:900px){
  .trio,.blocks,.two,.rules,.rules ul{grid-template-columns:minmax(0,1fr)}
  .wrap{padding:0 16px}
  .pg-head h1{font-size:32px}
  .dir-name{font-size:42px}
  .dir-idea{font-size:20px}
  .sw{grid-template-columns:repeat(2,minmax(0,1fr))}
  .wordmark{margin-left:0}
}
`;
