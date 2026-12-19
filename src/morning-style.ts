export const css = /* CSS */ `
:root{
  color-scheme:dark;
  --bg:#090e19; --surface:#111928; --inset:#0c1422; --edge:#263248;
  --ink:#f2f6ff; --muted:#a3b3cb; --copy:#cbd6e8;
  --cyan:#63e4ee; --violet:#b7a2ff; --sun:#ffbb85; --error:#ff929f;
  --mono:ui-monospace,'SFMono-Regular',Consolas,'Liberation Mono',monospace;
  --pad:clamp(18px,2vw,28px); --gap:18px;
}
:root.sunrise{
  color-scheme:light;
  --bg:#f8f3ed; --surface:#fffdfa; --inset:#f6f1ec; --edge:#ddd6d4;
  --ink:#171b36; --muted:#58627a; --copy:#373f57;
  --cyan:#006a7b; --violet:#6543a1; --sun:#9d4816; --error:#af2946;
}
*{box-sizing:border-box}
body,h1,h2,h3,p,figure,ul,ol{margin:0}
body{background:radial-gradient(ellipse 95% 520px at 55% 0,color-mix(in srgb,var(--violet) 9%,transparent),transparent),var(--bg);color:var(--ink);font:15px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
[hidden]{display:none!important}
.wrap{width:min(1280px,92%);margin:auto}
header{border-bottom:1px solid var(--edge);background:var(--bg)}
.row,nav,.tools,.logo,.hero-actions,#audio,h2,.eyebrow,.filters{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
.row{justify-content:space-between}
header .row{min-height:74px}
.logo,nav a,.hero-actions a{text-decoration:none}
.logo{color:var(--copy);font-size:17px;font-weight:530;letter-spacing:-.03em;gap:8px}
.logo b{color:var(--ink);font-size:21px;letter-spacing:.055em}
.icon{height:20px;width:20px;flex:none}
.logo .icon{width:34px;height:34px;color:var(--cyan);filter:drop-shadow(0 0 8px #46e7f66b)}
nav{gap:clamp(14px,2.3vw,36px)}
nav a{font-size:14px;font-weight:550;color:var(--muted);padding:10px 0}
a{color:var(--cyan);text-underline-offset:4px}
nav a:hover{color:var(--cyan)}
.skip{position:fixed;left:12px;top:-90px;padding:12px;z-index:2;background:var(--surface)}.skip:focus{top:12px}
:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
button,input,select,.hero-actions a{border:1px solid var(--edge);border-radius:10px;padding:9px 14px;font:600 14px/1.4 system-ui;color:var(--ink);background:var(--surface);min-height:42px}
button,.hero-actions a{display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;transition:border-color .18s,background .18s,transform .18s}
button:hover,select:hover{border-color:var(--cyan)}
button:active{transform:translateY(1px)}
.tools button{background:transparent;font-size:13px}
.tools .icon{height:17px;width:17px}#theme .icon{color:var(--sun)}
#theme[aria-pressed=true] .icon:first-child,#theme[aria-pressed=false] .icon:nth-child(2){display:none}
main{padding-top:26px}
main>*,#experiments>*{margin-bottom:var(--gap);scroll-margin-top:16px}
.hero{position:relative;isolation:isolate;overflow:hidden;background:#101632;border:1px solid #363958;border-radius:22px;color:#fff}
.sky{position:absolute;right:0;bottom:0;width:48%;height:100%;z-index:-2}
.hero:before{content:'';position:absolute;inset:0;z-index:-1;background:linear-gradient(90deg,#101632 0%,#10163200 68%),radial-gradient(ellipse at 30% 135%,#473b85a6,transparent 50%)}
.intro{padding:clamp(28px,3.2vw,46px)}
.eyebrow,.metric h3,.number{font:600 12px/1.5 var(--mono);letter-spacing:.1em;text-transform:uppercase}
.eyebrow{color:#ffca98}.eyebrow span{opacity:.55}
h1{font-size:clamp(39px,4.45vw,64px);letter-spacing:-.055em;line-height:1.09;margin:14px 0 9px;font-weight:670}
h1 em{font-style:normal;color:#ffc197;background:linear-gradient(105deg,#e9b4ff,#ffad90 62%,#ffda99);background-clip:text;-webkit-text-fill-color:transparent}
.intro p{color:#d1d5ef;font-size:clamp(16px,1.45vw,20px)}
.hero-actions{margin-top:25px}
.hero-actions a{color:#09212e;background:#74e3ed;border-color:transparent;padding-inline:18px;box-shadow:0 0 24px #45eaff15}
.hero-actions a:hover{background:#a3f4fc}
.hero-actions button{background:#141b37;color:#fff;border-color:#566080}
.hero-actions button:hover{border-color:#fff}
.hero-actions :focus-visible{outline-color:white}
.metrics,.duo,.flow,.stage{display:grid;gap:var(--gap);grid-template-columns:repeat(2,minmax(0,1fr))}
.metrics{grid-template-columns:repeat(4,minmax(0,1fr))}
.metric,.card,details,.stage,.revision{border:1px solid var(--edge);background:var(--surface);border-radius:16px;min-width:0}
.metric{--accent:var(--violet);display:grid;grid-template-columns:1fr auto;align-items:center;gap:5px;padding:20px 22px;background:linear-gradient(120deg,transparent 45%,color-mix(in srgb,var(--accent) 5%,transparent)),var(--surface)}
.metric:nth-child(2){--accent:var(--cyan)}.metric:nth-child(3){--accent:var(--sun)}.metric:nth-child(4){--accent:var(--violet)}
.metric h3{color:var(--copy);font-size:11px}
.metric strong{display:block;font-size:clamp(26px,2.5vw,37px);font-weight:620;letter-spacing:-.04em;font-variant-numeric:tabular-nums;line-height:1.2;margin-top:8px;animation:appear .55s ease-out}
.metric small{grid-column:1/-1;font-size:12px}
.glyph{color:var(--accent);position:relative;width:46px;height:46px;border-radius:50%;background:color-mix(in srgb,currentColor 9%,transparent);display:grid;place-items:center}
.glyph .icon{width:23px;height:23px}.ring{position:absolute;inset:-3px;width:52px;transform:rotate(-90deg);fill:none;stroke-width:3;stroke:currentColor}
.ring circle:first-child{opacity:.18}.ring circle+circle{animation:draw .85s ease-out}
@keyframes draw{from{stroke-dasharray:0 100}}
@keyframes appear{from{opacity:.35;transform:translateY(4px)}}
.card{padding:var(--pad)}
h2{font-size:clamp(19px,1.65vw,24px);line-height:1.25;letter-spacing:-.035em;font-weight:630}
h2 .icon{color:var(--cyan);width:23px;height:23px}
h3{font-size:16px;line-height:1.4}
p,li{color:var(--copy)}p{margin-top:10px}
small,.mono,code,output,time{font-size:13px;color:var(--muted)}.mono,code,output,time{font-family:var(--mono)}
#briefing{grid-template-columns:1.35fr 1fr}#briefing small{display:block;margin-top:12px}
.attention{background:linear-gradient(115deg,color-mix(in srgb,var(--sun) 5%,transparent),transparent),var(--surface)}
.attention .icon,li::marker{color:var(--sun)}ul{padding-left:18px;margin-top:12px;font-size:14px}li+li{margin-top:6px}
.flow{grid-template-columns:repeat(6,minmax(0,1fr));margin:22px 0;gap:22px}
.node{position:relative;--accent:var(--cyan)}.node:nth-child(3),.node:nth-child(4){--accent:var(--violet)}.node:nth-child(n+5){--accent:var(--sun)}
.node:not(:last-child):after{content:'';position:absolute;top:50%;left:100%;width:22px;height:2px;background:var(--accent);box-shadow:0 0 9px var(--accent);opacity:.58}
.agent{display:flex;position:relative;flex-direction:column;gap:6px;width:100%;height:100%;padding:17px 6px;background:var(--inset);border-radius:13px}
.agent svg{width:100%;max-width:122px;height:68px;color:var(--accent);filter:drop-shadow(0 1px 9px color-mix(in srgb,var(--accent) 22%,transparent));transition:transform .25s}
.agent svg g[fill]{fill:color-mix(in srgb,var(--accent) 12%,var(--inset))}
.agent:hover svg{transform:translateY(-3px)}
.agent[aria-pressed=true],.agent:hover{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,var(--inset))}
.agent[aria-pressed=true]{box-shadow:inset 0 -3px var(--accent)}
.agent b{font-size:15px}.agent time{font-weight:400;font-size:12px}
.number{position:absolute;top:8px;left:10px;color:var(--accent);font-size:10px}
.stage,.revision,details{background:var(--inset);border-radius:12px}
.stage,.revision{padding:18px 20px}.stage{align-items:center;animation:appear .28s ease-out}.stage h3{color:var(--cyan)}.stage p{margin-top:5px}.stage .mono{line-height:1.8}
#experiments .duo,.context .duo{margin-top:18px}
.revision .row+.row{border-top:1px solid var(--edge)}.revision .row{padding-block:5px;font-size:14px}
.segments{display:flex;gap:4px;margin:12px 0}.segments span{flex:1;border-radius:4px;height:6px;background:currentColor}
.pass{color:var(--cyan)}.fail{color:var(--error)}.unknown{color:var(--sun)}
.filters{margin-top:18px}.search{position:relative;flex:1;min-width:180px}.search .icon{position:absolute;top:12px;left:12px;color:var(--muted);width:17px;height:17px}
input,select{background:var(--inset);font-weight:450;max-width:100%}input{width:100%;padding-left:38px}input::placeholder{color:var(--muted)}
.scroll{overflow-x:auto;max-height:440px;margin-block:14px;scrollbar-color:var(--edge) var(--inset)}
table{width:100%;border-collapse:collapse;text-align:left;font:13px/1.5 var(--mono);color:var(--copy);font-variant-numeric:tabular-nums}
th,td{padding:11px;border-bottom:1px solid var(--edge)}th{position:sticky;top:0;background:var(--inset);color:var(--muted);font:600 13px system-ui}
th:last-child,td:last-child{text-align:right}tbody tr:hover{background:var(--inset)}
.badge{display:inline-block;font:600 12px/1.45 var(--mono);background:color-mix(in srgb,currentColor 9%,transparent);padding:4px 9px;border-radius:6px;max-width:100%;vertical-align:middle}
details{margin-top:14px}summary{cursor:pointer;padding:18px 20px}summary::marker{color:var(--cyan)}summary:hover strong{color:var(--cyan)}summary .badge{margin-left:8px}.subject,summary small{display:block;margin-top:6px}
.inside{padding:0 20px 20px}.trail summary{font-weight:600}.trail ol{list-style:none;padding:0 20px 16px 28px}.trail li{border-left:1px solid var(--edge);position:relative;margin:0;padding:0 0 14px 20px}.trail li:last-child{padding-bottom:0}.trail li:before{content:'';position:absolute;width:8px;height:8px;left:-4px;top:7px;background:var(--violet);box-shadow:0 0 10px color-mix(in srgb,var(--violet) 50%,transparent);border-radius:50%}.trail p{margin-top:4px}
.context{margin-top:36px}.context h3{color:var(--violet)}.context article+article h3{color:var(--sun)}.context p{font-size:14px}
footer{border-top:1px solid var(--edge);padding-block:14px 30px}footer p{font-size:13px;color:var(--muted)}
@media(max-width:1100px){
  .metric{padding:16px}.metric h3{letter-spacing:.04em}.glyph{zoom:.8}
  .flow{gap:14px}.node:not(:last-child):after{width:14px}.agent b{font-size:14px}
  .sky{width:52%}nav{gap:16px}.tools button{padding:9px}.tools span{display:none}
}
@media(max-width:940px){
  :root{--gap:14px}.wrap{width:94%}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
  #briefing,.stage{grid-template-columns:1fr}.flow{grid-template-columns:repeat(3,minmax(0,1fr))}.node:nth-child(3):after{display:none}
  .intro h1{max-width:9em}.sky{width:65%}.agent{padding:12px 6px}
  .filters .search{flex-basis:100%}.filters select{flex:auto}
}
@media(max-width:760px){
  header .row{padding-top:12px;gap:4px}nav{order:3;flex-basis:100%;justify-content:space-between;gap:4px}nav a{font-size:13px}
  .duo{grid-template-columns:1fr}.tools{gap:6px}.tools button{width:42px}
  .sky{width:75%}.hero:before{background:linear-gradient(90deg,#101632 5%,#101632aa 44%,transparent 80%)}
}
@media(max-width:650px){
  :root{--gap:12px;--pad:16px}.wrap{width:calc(100% - 28px)}body{font-size:14px}.logo{font-size:15px;gap:5px}.logo b{font-size:18px}.logo .icon{width:26px}
  main{padding-top:14px}.intro{padding:22px 20px 142px}.sky{width:100%;height:206px;mask-image:linear-gradient(transparent,#000 32%)}.hero:before{background:none}
  h1{font-size:clamp(34px,9vw,44px)}.eyebrow{font-size:10px;gap:6px}.intro p{font-size:14px}.hero-actions{margin-top:15px;gap:7px}.hero-actions button,.hero-actions a{font-size:13px;padding:8px 10px}
  .metric{position:relative;padding:14px;display:block}.glyph{position:absolute;right:14px;top:15px;zoom:.55}.metric h3{font-size:10px;letter-spacing:0;padding-right:20px}.metric strong{font-size:24px;margin:9px 0 6px}.metric small{display:block;line-height:1.35}
  .flow{gap:10px;margin:14px 0}.node:not(:last-child):after{width:10px}.agent b{font-size:clamp(10px,2.75vw,14px)}.agent time,.agent small{font-size:10px}.agent svg{height:48px}.agent{padding:18px 2px 12px}.number{top:4px;left:6px;font-size:9px}
  .stage,.revision,summary{padding:14px}.mono{font-size:12px}.revision .row{font-size:13px}.inside{padding:0 12px 14px}.trail ol{padding-left:16px}.trail li{padding-left:12px}
  input,select{font-size:16px}.filters{gap:8px}#source{width:100%}.filters .icon{top:14px}
  .scroll{max-height:480px}table{font-size:12px}th,td{padding:8px 5px}.badge{font-size:10px;padding:3px 5px}
  tr{display:grid;grid-template-columns:2fr 1fr 1.5fr;align-items:center;border-bottom:1px solid var(--edge)}td{border:0}td:nth-child(2){grid-area:1/1/2/3;font-weight:bold}td:nth-child(4){grid-area:1/3/2/4;text-align:right}td:first-child:before{content:'Attempt '}td:nth-child(3):before{content:'Exit '}td:nth-child(3){white-space:nowrap}td:last-child{white-space:nowrap}thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
  summary .badge{display:table;margin:8px 0 0}
}
@media(max-width:380px){.flow{grid-template-columns:repeat(2,minmax(0,1fr))}.node:nth-child(3):after{display:block}.node:nth-child(even):after,.glyph{display:none}.metric h3{padding:0}.metric strong{font-size:21px}.metric{padding:11px}.logo{font-size:13px}}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation:none!important;transition:none!important}.agent:hover svg,button:active{transform:none}}
@media print{
  @page{margin:13mm}
  :root{color-scheme:light}*,*:before,*:after{color:#161616!important;background:white!important;box-shadow:none!important;animation:none!important;filter:none!important;border-color:#bbb!important}
  body{font-size:10pt}header,.skip,.sky,.hero-actions,.interactive,.flow,.glyph,.hero:before,.icon{display:none!important}
  .wrap{width:100%}main,.intro,.card,.inside,summary,.stage,.revision{padding:5px}.hero,.card,.stage{border:0}.hero{overflow:visible}h1{font-size:23pt}h1 em{-webkit-text-fill-color:currentColor}h2{font-size:15pt}h3{font-size:11pt}
  .duo,.stage,#briefing{display:block!important}.stage[hidden]{display:block!important}.stage{border-top:1px solid}.metrics{grid-template-columns:repeat(4,1fr)}.metric{padding:8px}.metric strong{font-size:16pt}
  .scroll{max-height:none;overflow:visible}table{display:table;font-size:9pt}tr{display:table-row}th,td{display:table-cell;position:static;padding:4px;border-bottom:1px solid}.badge{font-size:9pt}td:before{content:none!important}thead{display:table-header-group;position:static;clip-path:none;width:auto;height:auto}
  .mono,small{font-size:8pt}details::details-content{content-visibility:visible}details:not([open])>*{display:block}tr,li,.stage,.revision,summary,.metric,.attention{break-inside:avoid}h2,h3,summary{break-after:avoid}
}
`;
