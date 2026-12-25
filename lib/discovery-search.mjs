// Local, read-only search. An index only contains routes already visible on
// this connection. It never consults the filesystem, an engine or a provider.
import {intents} from './discovery-intents.mjs';
import {concepts,splitIdentifiers} from './discovery-concepts.mjs';
import {canRetry,retrySearch,queryGuard} from './discovery-retry.mjs';

const readShortcuts=['查看编辑器键盘快捷键','Read editor keyboard shortcuts',
 '快捷键 热键 键位 编辑器快捷键 键盘快捷键','keyboard shortcut|hotkey|editor bindings'];
function vocabulary(profile,route){
 if(profile!=='full'&&route==='workshop.shortcuts')return readShortcuts;
 return Object.hasOwn(intents,route)?intents[route]:null;
}
export function intentLabel(profile,route){
 const data=vocabulary(profile,route);
 return data?data[0]+' · '+data[1]:route;
}

const han=/^\p{Script=Han}+$/u;
const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh',{granularity:'word'}):null;
const ignored=new Set(('a an the of by on in at for to from with and or as can could would should will how my me i we our this that please '+
 'is are was do does it about into using want need like which via what where when any let some godot').split(' '));
const broad=new Set(('query help command operation check find get set list show read view search inspect see run open load start create add use file game live project editor runtime node configure release send stop convert enable activate update delete change make play input '+
 '查找 搜索 查看 查询 获取 检查 读取 设置 运行 帮助 脚本 节点 场景 物体 显示 游戏 编辑器 运行时 项目 文件 创建 新建 添加 状态 修改 计算 删除 同步 启动 生成 打开 关闭 使用 自动 选择 操作 处理 清单').split(' '));
// Keep the original text as well. A short expression such as 当前场景 can
// carry an intent, but 当前 is incidental in 保存当前场景.
const filler=/请帮忙|帮我|帮忙|能否|麻烦|请问|我想要?|能不能够?|怎么(?:样)?|如何|可不可以|想要|一下子?|给我|一[个份次张条组段]|那个|这个|这里|现有的|当前|正在|现在|目前|是否|哪些|什么|看看|的|了|里|请|把|将|个|最/gu;
const noise=new Set('哪些 是否 什么 多少 这个 那个 这些 一个 一份 一张 一段 一下 现在 正在 当前 目前 所有 之前 怎么 怎样 如何 哪一 几个 没有 已有 已经 最新 可以 哪个'.split(' '));
const technical=new Set('fps p50 p95 p99 glb webm msbuild wav rms adb pck lsp dap webgl gdshader navmesh gdscript gltf tilemap tilemaplayer meshLibrary'.toLowerCase().split(' '));
const scope={editor:'编辑器',scene:'编辑器',node:'编辑器',signal:'编辑器',workshop:'编辑器',runtime:'运行时 游戏',world:'运行时 世界',project:'项目 工程',debug:'调试 调试器 dap',lsp:'语言服务 lsp',build:'构建 打包'};
const forms=new Map(Object.entries({
 running:'run',creating:'create',deleting:'delete',editing:'edit',making:'make',
 profiling:'profile',moving:'move',writing:'write',saving:'save',playing:'play',
 debugging:'debug',compiling:'compile',timing:'time',changing:'change',slower:'slow',
 paused:'pause',stopping:'stop',loading:'load',reloading:'reload',building:'build',
 compilation:'compile',validation:'validate',verification:'verify',installation:'install',
 configuration:'configure',comparison:'compare',generation:'generate',creation:'create',
 removal:'remove',deletion:'delete',deployment:'deploy',selection:'select',connection:'connect',
 rendering:'render',detection:'detect',translation:'translate',
 activation:'activate',replacement:'replace',evaluation:'evaluate',restoration:'restore',
 installing:'install',validating:'validate',verifying:'verify',comparing:'compare',listing:'list'
}));
function lemma(s){
 if(forms.has(s))return forms.get(s);
 if(s.length>4&&s.endsWith('ies'))return s.slice(0,-3)+'y';
 if(s.length>3&&s.endsWith('s')&&!/(ss|us|is|ics|gesis)$/.test(s))return s.slice(0,-1);
 return s;
}
function words(text){
 const split=splitIdentifiers(text);
 return (split.match(/\p{Script=Han}+|[23]d|[a-z][a-z0-9]*/gu)??[]).filter(x=>!ignored.has(x)).map(lemma);
}

// Use curated phrases first and word boundaries next. Do not treat random
// crossing fragments as words. Never index a shared multi-op tool's prose as though
// it applied equally to each of its operations.
function termsFor(row,profile){
 const table=new Map();
 function put(key,weight){
  if(key.length>1&&!noise.has(key)&&weight>(table.get(key)??0))table.set(key,weight);
 }
 function add(text,weight,phrase=false){
  let latin=[];
  for(const token of words(text)){
   if(han.test(token)){
    latin=[];
    if(phrase)put(token,weight);
    if(segmenter)for(const {segment}of segmenter.segment(token))put(segment,weight*.66);
    else put(token,weight*.5);
   }else{
    put(token,weight*(phrase ? .75 : 1));
    if(phrase){
     latin.push(token);
     if(latin.length>4)latin.shift();
     if(latin.length>1)put(latin.join(' '),weight);
    }
   }
  }
 }
 const data=vocabulary(profile,row.route);
 if(data){
  const [cn,en,zh,english]=data;
  add(cn,1.35);
  add(en,1.2);
  for(const word of zh.split(' '))add(word,2.35,true);
  for(const word of english.split('|')){
   add(word,2.35,true);
   const parts=words(word);
   if(parts.length===1)put(parts[0],2.35);
  }
 }
 const [group,verb]=row.route.split('.');
 const category=scope[group];
 if(typeof category==='string')for(const w of category.split(' '))put(w,1.0);
 if(verb&&['node','signal','editor'].includes(group))add(verb+' '+group,2.3,true);
 add(row.tool.slice(6),.78);
 add(row.route,2.25,true);
 if(row.op)add(row.op,2.2,true);
 add(row.hint,.52);
 return table;
}

// One dropped, added, substituted or transposed character. Compare only
// candidates sharing a deletion key; short fragments never expand to edits.
function oneEdit(a,b){
 if(a===b||Math.abs(a.length-b.length)>1)return false;
 if(a.length>b.length)[a,b]=[b,a];
 let i=0;
 while(i<a.length&&a[i]===b[i])i++;
 if(a.length!==b.length)return a.slice(i)===b.slice(i+1);
 return a.slice(i+1)===b.slice(i+1)||
  a[i]===b[i+1]&&a[i+1]===b[i]&&a.slice(i+2)===b.slice(i+2);
}
function* variants(key){
 yield key;
 for(let i=0;i<key.length;i++)yield key.slice(0,i)+key.slice(i+1);
}
function compile(rows,profile,extensions){
 const postings=new Map(),spelling=new Map(),compounds=new Map();
 for(const [id,row]of rows.entries()){
  if(Object.hasOwn(intents,row.route)===extensions)continue;
  for(const [key,weight]of termsFor(row,profile)){
   if(!postings.has(key))postings.set(key,[]);
   postings.get(key).push({id,weight});
  }
 }
 for(const [key,entries]of postings){
  const rarity=1+Math.log((rows.length+4)/(entries.length+3))*.34;
  const common=broad.has(key);
  // A compact second-pass key can recover e.g. 'takescreenshot' as a
  // phrase. Keep ambiguous keys instead of silently picking the first row.
  if(key.includes(' ')&&key.length<=48&&entries.some(e=>e.weight>=2)){
   const joined=key.replaceAll(' ','');
   if(!compounds.has(joined))compounds.set(joined,[]);
   compounds.get(joined).push(key);
  }
  const canCorrect=key.length>=4&&key.length<=24&&!key.includes(' ')&&entries.some(x=>x.weight>=1.6);
  if(canCorrect)for(const variant of variants(key)){
   if(!spelling.has(variant))spelling.set(variant,new Set());
   spelling.get(variant).add(key);
  }
  for(const entry of entries)entry.value=entry.weight*rarity*(common ? .62 : technical.has(key)&&entry.weight>=2 ? 1.55 : 1);
 }
 return {postings,spelling,compounds};
}

// Catalog calls construct a fresh compact() each time. Share only immutable
// built-in term postings, keyed by profile and ordered visible route names.
// Never cache queries, live specs, project data or custom tool descriptions.
const catalogs=new Map();
function lookup(rows,profile){
 const names=rows.map(r=>Object.hasOwn(intents,r.route)?r.route:'');
 const key=profile+'|'+names.join('|');
 let result=catalogs.get(key);
 if(result)catalogs.delete(key);
 else result=compile(rows,profile,false);
 catalogs.set(key,result);
 if(catalogs.size>4)catalogs.delete(catalogs.keys().next().value);
 if(!names.includes(''))return result;
 // Extension data belongs only to this search instance. Reuse the built-in
 // postings without ever sharing per-project text or changing their row IDs.
 const extra=compile(rows,profile,true);
 function overlay(base,local){
  return {
   has:key=>base.has(key)||local.has(key),
   get:key=>!local.has(key)?base.get(key):!base.has(key)?local.get(key):[...base.get(key),...local.get(key)]
  };
 }
 return {postings:overlay(result.postings,extra.postings),spelling:overlay(result.spelling,extra.spelling),
  compounds:overlay(result.compounds,extra.compounds)};
}

// A Han character or a Latin word occupies one slot. Multiple overlapping
// strings can explain a slot, but only the strongest one contributes. This
// avoids inflating confidence by repeating substrings of one longer alias.
function rank(rows,{postings,spelling},query){
 const found=new Map(),slots=[],chunks=[];
 for(const word of words(query)){
  const chinese=han.test(word);
  if(chunks.at(-1)?.chinese!==chinese)chunks.push({chinese,keys:[]});
  for(const part of chinese?word:[word]){
   chunks.at(-1).keys.push(slots.length);
   slots.push({part,weight:chinese ? .55 : 1});
  }
 }
 function match(term,ids,scale=1,typo=false){
  const entries=postings.get(term);
  if(!entries)return;
  const factor=scale*(1+Math.min(4,ids.length-1)*.10);
  for(const {id,weight,value}of entries){
   if(!found.has(id))found.set(id,new Map());
   const best=found.get(id),strength=factor*value;
   const hit={term,strength,weight,typo};
   for(const n of ids)if(strength>(best.get(n)?.strength??0))best.set(n,hit);
  }
 }
 function correct(term,ids){
  // A three-letter fragment can be a dropped letter in a four-letter noun.
  // Allow it only in a multiword English request. A single fragment is noise.
  const short=slots.length>1&&/^[a-z]{3}$/.test(term);
  if(postings.has(term)||(term.length<4&&!short)||term.length>24)return;
  const near=new Set();
  for(const key of variants(term))for(const candidate of spelling.get(key)??[]){
   if(ids.length===1&&slots.length===1&&term.length<6&&!postings.get(candidate)?.some(e=>e.weight>=2.25))continue;
   if(oneEdit(term,candidate))near.add(candidate);
  }
  if(near.size>3)return; // too ambiguous to silently correct
  for(const candidate of near)match(candidate,ids,.64,true);
 }
 function phrases(keys,chinese,scale=1){
  for(let i=0;i<keys.length;i++){
   let term='';
   for(let j=i;j<keys.length&&j<i+(chinese?12:4);j++){
    term+=(j===i||chinese?'':' ')+slots[keys[j]].part;
    if(postings.has(term))match(term,keys.slice(i,j+1),scale);
   }
  }
 }
 for(const {chinese,keys}of chunks){
  phrases(keys,chinese);
  if(!chinese){
   for(const i of keys)correct(slots[i].part,[i]);
   continue;
  }
  const text=keys.map(i=>slots[i].part).join('');
  // Both arrays count Unicode code points, including supplementary Han.
  const mask=Array.from(text.replace(filler,m=>' '.repeat(m.length)));
  for(const [i,part]of mask.entries())if(part===' ')slots[keys[i]].weight=.10;
  const shorter=keys.filter(i=>slots[i].weight>.1);
  if(shorter.length!==keys.length)phrases(shorter,true,.98);
  correct(shorter.map(i=>slots[i].part).join(''),shorter);
 }
 const hints=concepts(query);
 for(const [id,row]of rows.entries())if(hints.has(row.route)&&!found.has(id))found.set(id,new Map());
 const total=slots.reduce((n,s)=>n+s.weight,0)||1;
 const ranked=[];
 for(const [id,best]of found){
  const r=rows[id],byTerm=new Map();
  let score=0,covered=0,meaningful=0,typo=false,known=false,strong=false;
  for(const [n,hit]of best){
   const size=slots[n].weight;
   score+=hit.strength*size;
   covered+=size;
   if(!broad.has(hit.term)&&hit.weight>.6)meaningful+=size;
   if(hit.typo)typo=true;else known=true;
   if(hit.weight>=2&&!broad.has(hit.term))strong=true;
   byTerm.set(hit.term,(byTerm.get(hit.term)??0)+size*hit.strength);
  }
  const coverage=covered/total;
  const cue=hints.get(r.route);
  if(!cue&&(!meaningful&&coverage<.6&&byTerm.size<2||!known&&coverage<.75))continue;
  const matched_terms=[...byTerm].sort((a,b)=>b[1]-a[1]).slice(0,6).map(x=>x[0]);
  score*=.60+.4*coverage;
  if(query.toLowerCase()===r.op)score+=8;
  ranked.push({r,id,matched_terms,typo,known,coverage,strong,meaningful,score,cue});
 }
 // Typed scope/action pairs disambiguate related operations, including
 // start vs. stop. Preserve the lexical score for close alternatives.
 const scale=Math.max(7,...ranked.map(x=>x.score*.9));
 for(const x of ranked)if(x.cue){
  x.score+=scale*x.cue.weight;
  x.matched_terms=[...new Set([...x.matched_terms,...x.cue.terms])].slice(0,7);
 }
 ranked.sort((a,b)=>b.score-a.score||a.id-b.id);
 if(!ranked.length)return [];
 const peak=ranked[0].score;
 const unambiguous=!ranked[1]||ranked[1].score<peak*.81;
 // If no visible route satisfies a strong action cue (e.g. a write on a
 // read-only connection), never endorse a lexical neighbour as a good hit.
 // No hidden identifier is included in the results or suggested queries.
 const explicitWrite=/删|清空|移除|丢弃|卸载|改|设置|写入|更新|赋值|新建|添加|创建|保存|\b(?:remove|delete|drop|set|create|update|add|save|write|modify|change)\b/iu.test(query);
 const threshold=explicitWrite ? .7 : 1;
 const noVisibleAction=[...hints.values()].some(h=>h.weight>=threshold)&&!ranked.some(x=>x.cue?.weight>=threshold);
 const caution=noVisibleAction||queryGuard(query)||/禁止|不许|别再|不想|不要|不能|不需要|无需|没法|无法|条件断点|(?:^|[，。 ]|请)别|(?:不|别|勿)(?:执行|打开|关闭|删|停止|改|写|设置|修改)|\b(?:not|never|avoid|conditional|don['’]t)\b/iu.test(query);
 for(const [i,x]of ranked.entries()){
  x.confidence='low';
  if((x.meaningful&&x.coverage>=.61||x.cue?.weight>=.7)&&x.score>=peak*.5&&(!x.typo||x.known)&&!caution)x.confidence='medium';
  if(i===0&&unambiguous&&x.strong&&!x.typo&&!caution&&x.coverage>=.8&&x.meaningful>=x.coverage*total*.55)x.confidence='high';
 }
 return ranked;
}

export function createSearch(rows,profile){
 let cache;
 const search=query=>{
  const normalized=query.normalize('NFKC').trim(),q=normalized.toLowerCase();
  const row=(r,confidence,term)=>({r,confidence,matched_terms:term?[term]:[]});
  if(!q||q==='godot')return rows.map(r=>row(r,'browse'));
  const name=q.replace(/^(?:(?:godot +)?(?:command|operation|tool|route)\b|操作名?|工具名?|命令|路由)\s*[:：]?\s*/u,'');
  const exact=rows.find(r=>r.route===query.trim())??rows.find(r=>r.route.toLowerCase()===q||r.route.toLowerCase()===name);
  if(exact)return [row(exact,'exact',exact.route)];
  const tools=rows.filter(r=>[r.tool.toLowerCase(),r.tool.slice(6).toLowerCase()].includes(q));
  if(tools.length)return tools.map(r=>row(r,tools.length===1?'high':'medium',q));
  // Treat a misspelled route as a lookup, never as an instruction. Do not
  // reinterpret a hidden canonical route as a similarly spelled visible one.
  if(/^[a-z][\w]*\.[a-z][\w]*$/.test(q)&&!/\.(?:gd|cs|glb|tscn|tres)$/.test(q)){
   if(Object.hasOwn(intents,q))return [];
   const near=rows.filter(r=>oneEdit(q,r.route)).map(r=>({...row(r,'low',r.route),typo:true}));
   if(near.length)return near;
   // A Godot Class.member expression isn't a command. Offer local API lookup
   // without claiming that the member exists or that its code was examined.
   if(/^(?:[A-Z][A-Za-z0-9]*[A-Z0-9][A-Za-z0-9]*|Node|Control|Resource|Object|Input|Engine|Button)\.[a-z]\w*$/.test(normalized)){
    return rows.filter(r=>r.route==='project.docs'||r.route==='project.api').map(r=>row(r,'low','Class.member'));
   }
   return [];
  }
  cache??=lookup(rows,profile);
  return rank(rows,cache,normalized);
 };
 search.canRetry=canRetry;
 search.retry=(query,primary)=>{
  if(!canRetry(query,primary))return primary;
  cache??=lookup(rows,profile);
  return retrySearch(query,primary,rows,cache,words);
 };
 return search;
}
