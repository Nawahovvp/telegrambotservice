const TG = "https://api.telegram.org";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPES = "https://www.googleapis.com/auth/spreadsheets";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/telegram/webhook" && request.method === "POST") {
      const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (!env.TELEGRAM_WEBHOOK_SECRET || secret !== env.TELEGRAM_WEBHOOK_SECRET)
        return new Response("Forbidden", {status:403});
      const update = await request.json();
      ctx.waitUntil(handleUpdate(update, env));
      return Response.json({ok:true});
    }
    if (url.pathname === "/api/dashboard" && request.method === "GET") {
      const auth = await verifyWebAppInitData(url.searchParams.get("initData") || "", env.TELEGRAM_BOT_TOKEN);
      if (!auth) return Response.json({error:"Unauthorized"}, {status:401});
      const rows = await getSheetValues(env, "Transactions!A2:J");
      const mine = rows.filter(r => String(r[1] || "") === String(auth.user.id));
      return Response.json({user:auth.user, transactions:mine.slice(-500).reverse()});
    }
    if (url.pathname === "/health") return Response.json({ok:true});
    return env.ASSETS.fetch(request);
  }
};

async function handleUpdate(u, env) {
  try {
    if (u.message) {
      const m=u.message, chatId=m.chat.id, user=m.from;
      if (m.chat.type !== "private") return;
      await ensureUser(env,user);
      if (m.text === "/start" || m.text === "/help") {
        await sendMessage(env,chatId,
          `สวัสดี ${user.first_name || ""} 👋\nส่งรูปใบเสร็จ/สลิป หรือพิมพ์รายการ เช่น\nรายจ่าย ค่าอาหาร 120 บาท\nรายรับ เงินเดือน 25000 บาท\n\nระบบจะให้ตรวจสอบก่อนบันทึกทุกครั้ง`);
        return;
      }
      if (m.text === "/dashboard") {
        await sendMessage(env,chatId,"เปิด Dashboard ได้จากปุ่มเมนูด้านล่าง หรือเปิด Mini App ที่ตั้งค่าไว้กับ Bot");
        return;
      }
      if (m.photo?.length) {
        await sendMessage(env,chatId,"กำลังอ่านรูปให้ครับ…");
        const photo=m.photo[m.photo.length-1];
        const bytes=await getTelegramFile(env,photo.file_id);
        const mime="image/jpeg";
        const parsed=await analyzeImage(env,bytes,mime);
        await createPending(env,chatId,user.id,parsed,m.message_id);
        return;
      }
      if (m.text && !m.text.startsWith("/")) {
        const parsed=await analyzeText(env,m.text);
        await createPending(env,chatId,user.id,parsed,m.message_id);
      }
    }
    if (u.callback_query) await handleCallback(u.callback_query,env);
  } catch(e) {
    console.error("update error",e);
    const chatId=u.message?.chat?.id || u.callback_query?.message?.chat?.id;
    if (chatId) await sendMessage(env,chatId,"ขออภัย ระบบประมวลผลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
  }
}

async function ensureUser(env,u) {
  const existing=await findUser(env,u.id);
  if (existing) return;
  await appendRows(env,"Users!A:F",[[
    new Date().toISOString(),String(u.id),u.username||"",u.first_name||"",u.last_name||"","active"
  ]]);
}
async function findUser(env,id) {
  const rows=await getSheetValues(env,"Users!A2:F");
  return rows.find(r=>String(r[1]||"")===String(id));
}
async function createPending(env,chatId,userId,p,sourceId) {
  const normalized={
    type: p.type==="income"?"income":"expense",
    date: validDate(p.date),
    category: clean(p.category||"อื่นๆ",40),
    description: clean(p.description||"ไม่ระบุรายละเอียด",180),
    amount: Number(p.amount),
    merchant: clean(p.merchant||"",100),
    note: clean(p.note||"",180)
  };
  if (!Number.isFinite(normalized.amount) || normalized.amount<=0 || normalized.amount>100000000) {
    await sendMessage(env,chatId,"อ่านยอดเงินไม่ชัดเจนครับ กรุณาส่งรูปใหม่หรือพิมพ์รายการพร้อมยอดเงิน");
    return;
  }
  const id=crypto.randomUUID();
  await env.PENDING.put(`p:${id}`,JSON.stringify({userId:String(userId),data:normalized}),{expirationTtl:900});
  const label=normalized.type==="income"?"รายรับ":"รายจ่าย";
  const text=`ตรวจสอบรายการก่อนบันทึก\n\nประเภท: ${label}\nวันที่: ${normalized.date}\nหมวดหมู่: ${normalized.category}\nรายละเอียด: ${normalized.description}\nร้านค้า/ผู้จ่าย: ${normalized.merchant||"-"}\nยอดเงิน: ${normalized.amount.toLocaleString("th-TH")} บาท\n\nกดยืนยันเพื่อบันทึก`;
  await sendMessage(env,chatId,text,{
    inline_keyboard:[[
      {text:"✅ ยืนยันบันทึก",callback_data:`ok:${id}`},
      {text:"❌ ยกเลิก",callback_data:`no:${id}`}
    ]]
  });
}
async function handleCallback(q,env) {
  const [action,id]=(q.data||"").split(":");
  const key=`p:${id}`, raw=await env.PENDING.get(key);
  if (!raw) { await answerCallback(env,q.id,"รายการหมดอายุหรือถูกดำเนินการแล้ว"); return; }
  const pending=JSON.parse(raw);
  if (String(q.from.id)!==pending.userId) {
    await answerCallback(env,q.id,"รายการนี้ไม่ใช่ของคุณ"); return;
  }
  if (action==="no") {
    await env.PENDING.delete(key);
    await answerCallback(env,q.id,"ยกเลิกรายการแล้ว");
    await sendMessage(env,q.message.chat.id,"ยกเลิกรายการแล้วครับ");
    return;
  }
  if (action==="ok") {
    const d=pending.data, now=new Date().toISOString();
    await appendRows(env,"Transactions!A:J",[[
      now,String(q.from.id),d.date,d.type,d.category,d.description,d.merchant,d.amount,d.note,"telegram"
    ]]);
    await env.PENDING.delete(key);
    await answerCallback(env,q.id,"บันทึกเรียบร้อย");
    await sendMessage(env,q.message.chat.id,`บันทึก${d.type==="income"?"รายรับ":"รายจ่าย"} ${d.amount.toLocaleString("th-TH")} บาทเรียบร้อยแล้ว ✅`);
  }
}
async function analyzeText(env,text) {
  const prompt=`แปลงข้อความเป็น JSON สำหรับบัญชีรายรับรายจ่ายภาษาไทยเท่านั้น ห้ามเดายอดเงิน ถ้าไม่พบ amount ให้เป็น 0
รูปแบบ {"type":"income|expense","date":"YYYY-MM-DD","category":"หมวดหมู่","description":"รายละเอียด","merchant":"ร้านค้าหรือผู้จ่าย","amount":ตัวเลข,"note":""}
วันนี้ ${new Date().toISOString().slice(0,10)}. ข้อความ: ${text}`;
  return gemini(env,prompt);
}
async function analyzeImage(env,bytes,mime) {
  const b64=bytesToBase64(bytes);
  const prompt=`อ่านข้อความจากใบเสร็จหรือสลิป แล้วแปลงเป็น JSON เท่านั้น ห้ามเดายอดเงิน หากอ่านยอดไม่ได้ให้ amount=0
{"type":"income|expense","date":"YYYY-MM-DD","category":"หมวดหมู่","description":"รายละเอียด","merchant":"ร้านค้าหรือผู้จ่าย","amount":ตัวเลข,"note":"ข้อมูลสำคัญ"}
กำหนดให้สลิปเงินเข้าหรือหลักฐานรับเงินเป็น income; ใบเสร็จซื้อสินค้าเป็น expense. วันนี้ ${new Date().toISOString().slice(0,10)}.`;
  return gemini(env,prompt,{inline_data:{mime_type:mime,data:b64}});
}
async function gemini(env,prompt,imagePart) {
  if (!env.GEMINI_API_KEY) throw new Error("Missing GEMINI_API_KEY");
  const parts=[{text:prompt}]; if(imagePart) parts.push(imagePart);
  const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL||"gemini-2.5-flash"}:generateContent?key=${env.GEMINI_API_KEY}`,{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({contents:[{parts}],generationConfig:{responseMimeType:"application/json",temperature:0.1}})
  });
  if(!r.ok) throw new Error("Gemini error "+r.status+" "+(await r.text()));
  const j=await r.json();
  const t=j.candidates?.[0]?.content?.parts?.map(x=>x.text||"").join("")||"{}";
  return JSON.parse(t.replace(/^```json|```$/g,"").trim());
}
async function getTelegramFile(env,fileId) {
  const meta=await tg(env,"getFile",{file_id:fileId});
  const r=await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${meta.result.file_path}`);
  if(!r.ok) throw new Error("Telegram file download failed");
  return new Uint8Array(await r.arrayBuffer());
}
async function sendMessage(env,chatId,text,replyMarkup) {
  return tg(env,"sendMessage",{chat_id:chatId,text, ...(replyMarkup?{reply_markup:replyMarkup}:{})});
}
async function answerCallback(env,id,text) { return tg(env,"answerCallbackQuery",{callback_query_id:id,text}); }
async function tg(env,method,body) {
  const r=await fetch(`${TG}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const j=await r.json(); if(!j.ok) throw new Error(j.description||"Telegram API error"); return j;
}
async function googleAccessToken(env) {
  const sa=JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const now=Math.floor(Date.now()/1000);
  const head=b64url(JSON.stringify({alg:"RS256",typ:"JWT"}));
  const claim=b64url(JSON.stringify({iss:sa.client_email,scope:SCOPES,aud:GOOGLE_TOKEN_URL,iat:now,exp:now+3600}));
  const unsigned=`${head}.${claim}`;
  const pem=sa.private_key.replace(/-----[^-]+-----/g,"").replace(/\s/g,"");
  const key=await crypto.subtle.importKey("pkcs8",fromBase64(pem),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const sig=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(unsigned));
  const assertion=`${unsigned}.${b64urlBytes(new Uint8Array(sig))}`;
  const r=await fetch(GOOGLE_TOKEN_URL,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion})});
  const j=await r.json(); if(!r.ok) throw new Error("Google auth failed "+JSON.stringify(j)); return j.access_token;
}
async function sheets(env,range,method="GET",values) {
  const token=await googleAccessToken(env);
  const url=`https://sheets.googleapis.com/v4/spreadsheets/${env.SHEET_ID}/values/${encodeURIComponent(range)}${method==="GET"?"?":"?valueInputOption=USER_ENTERED"}`;
  const r=await fetch(url,{method:method==="GET"?"GET":"PUT",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},...(method==="GET"?{}:{body:JSON.stringify({majorDimension:"ROWS",values})})});
  const j=await r.json(); if(!r.ok) throw new Error("Sheets API "+JSON.stringify(j)); return j;
}
async function getSheetValues(env,range) { const j=await sheets(env,range); return j.values||[]; }
async function appendRows(env,range,values) {
  const token=await googleAccessToken(env);
  const url=`https://sheets.googleapis.com/v4/spreadsheets/${env.SHEET_ID}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  const r=await fetch(url,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({majorDimension:"ROWS",values})});
  const j=await r.json(); if(!r.ok) throw new Error("Sheets append "+JSON.stringify(j)); return j;
}
function validDate(v){const s=String(v||"").slice(0,10);return /^\d{4}-\d{2}-\d{2}$/.test(s)?s:new Date().toISOString().slice(0,10)}
function clean(v,n){return String(v||"").replace(/[<>]/g,"").trim().slice(0,n)}
function bytesToBase64(bytes){let s="";for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(s)}
function fromBase64(s){const b=atob(s);return Uint8Array.from(b,c=>c.charCodeAt(0))}
function b64url(s){return btoa(unescape(encodeURIComponent(s))).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_")}
function b64urlBytes(b){return btoa(String.fromCharCode(...b)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_")}
async function verifyWebAppInitData(initData,botToken) {
  if(!initData||!botToken)return null;
  const p=new URLSearchParams(initData), hash=p.get("hash"); if(!hash)return null;
  p.delete("hash");
  const data=[...p.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join("\n");
  const secret=await crypto.subtle.sign; // keep crypto API local
  const key0=await crypto.subtle.importKey("raw",new TextEncoder().encode(botToken),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const webSecret=await crypto.subtle.sign("HMAC",await crypto.subtle.importKey("raw",new TextEncoder().encode("WebAppData"),{name:"HMAC",hash:"SHA-256"},false,["sign"]),new TextEncoder().encode(botToken));
  const key=await crypto.subtle.importKey("raw",webSecret,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(data)));
  const hex=[...sig].map(x=>x.toString(16).padStart(2,"0")).join("");
  if(hex!==hash)return null;
  const authDate=Number(p.get("auth_date")||0);
  if(Date.now()/1000-authDate>86400)return null;
  try{return {user:JSON.parse(p.get("user")||"{}")}}catch{return null}
}
