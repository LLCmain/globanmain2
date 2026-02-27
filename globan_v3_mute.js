/* Cloudflare Worker - Telegram Global Ban Bot

BOT_TOKEN: 8556697210:AAEdHIhlhMbyur9NMwGbTTXcDBhyKd1lroE
SUPER_ADMIN_ID: 8426612349
ADMIN_GC_ID: -5181986738

KV binding required: GLOBAL_BAN
*/

const BOT_TOKEN = "8574986440:AAHbNgV5aYgfVaXcuvxUVB2oZcrut6LbSeg";
const ADMIN_GC_ID = "-1003868918048";
const ADMIN_GC_TITLE = "Globan admin system";
const SUPER_ADMIN_ID = "8280809263";

export default {
  async fetch(request, env) {
    console.log("=== REQUEST ===");
    
    if (request.method !== "POST") return new Response("OK");

    let update;
    try {
      update = await request.json();
    } catch (e) {
      return new Response("OK");
    }

    // Handle callback queries (button presses)
    if (update.callback_query) {
      return await handleCallbackQuery(env, update.callback_query);
    }

    // Handle my_chat_member (bot added/removed)
    if (update.my_chat_member) {
      return await handleMyChatMember(env, update.my_chat_member);
    }

    // Handle regular messages
    if (!update.message) return new Response("OK");

    const msg = update.message;
    const chat = msg.chat;
    const user = msg.from;
    const text = msg.text || "";

    // Cleanup expired mutes periodically
    await cleanupExpiredMutes(env);

    // Check if user is muted (only in groups)
    if (chat.type === "group" || chat.type === "supergroup") {
      const muteInfo = await getMuteInfo(env, user.id);
      if (muteInfo) {
        // Delete the muted user's message
        await deleteMessage(chat.id, msg.message_id);
        
        // Optionally notify (uncomment if needed)
        // await sendMessage(chat.id, `🔇 ${user.username || user.first_name} is muted. Message deleted.`);
        
        return new Response("OK");
      }
    }

    console.log("Message:", user?.id, chat?.id, text.substring(0, 30));

    if (user?.is_bot) return new Response("OK");
    if (!text.startsWith("/")) return new Response("OK");

    const parts = text.split(" ");
    const cmd = parts[0].replace("/", "").split("@")[0].toLowerCase();
    const args = parts.slice(1);

    // Route commands
    switch (cmd) {
      case "start":
        return await handleStart(env, chat, user);
      
      case "register":
        return await handleRegister(env, chat, user, args);
      
      case "unregister":
        return await handleUnregister(env, chat, user);
      
      case "list_registered":
      case "list":
        return await handleList(env, chat.id);
      
      case "globan":
      case "ban":
        return await handleGlobalBan(env, chat, user, msg, args);
      
      case "set_admingc":
        return await handleSetAdminGc(env, chat, user);
      
      case "unset_admingc":
        return await handleUnsetAdminGc(env, chat, user);
      
      case "admin":
        return await handleAdmin(env, chat, user, args);
      
      case "list_admins":
        return await handleListAdmins(env, chat.id);
      
      case "my_id":
        await sendMessage(chat.id, `Your ID: ${user.id}`);
        return new Response("OK");
      
      case "mute":
        return await handleMute(env, chat, user, msg, args);
      
      case "unmute":
        return await handleUnmute(env, chat, user, msg, args);
    }

    return new Response("OK");
  }
};

// ---------- TELEGRAM API ----------
async function telegram(method, body = {}) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    return await res.json();
  } catch (e) {
    console.log("Telegram error:", e);
    return { ok: false, error: e };
  }
}

async function getBotId() {
  const r = await telegram("getMe", {});
  return r?.result?.id || null;
}

async function sendMessage(chatId, text, replyMarkup = null) {
  const params = { chat_id: chatId, text: text };
  if (replyMarkup) params.reply_markup = replyMarkup;
  return telegram("sendMessage", params);
}

async function editMessage(chatId, messageId, text, replyMarkup = null) {
  const params = { chat_id: chatId, message_id: messageId, text: text };
  if (replyMarkup) params.reply_markup = replyMarkup;
  return telegram("editMessageText", params);
}

async function deleteMessage(chatId, messageId) {
  return telegram("deleteMessage", { chat_id: chatId, message_id: messageId });
}

async function answerCallback(callbackId, text, showAlert = false) {
  return telegram("answerCallbackQuery", { callback_query_id: callbackId, text: text, show_alert: showAlert });
}

async function isAdmin(chatId, userId) {
  const res = await telegram("getChatMember", { chat_id: chatId, user_id: userId });
  return res?.ok && res?.result && ["administrator", "creator"].includes(res.result.status);
}

async function inviteUserToChat(chatId, userId) {
  try {
    const res = await telegram("addChatMember", { chat_id: chatId, user_id: userId });
    return res?.ok;
  } catch (e) {
    console.log("Error inviting user:", e);
    return false;
  }
}

// ---------- USER HELPERS ----------
async function getUserInfo(userId) {
  try {
    const res = await telegram("getChat", { chat_id: userId });
    if (res?.ok && res?.result) {
      return {
        id: res.result.id,
        username: res.result.username || null,
        first_name: res.result.first_name || "Unknown",
        last_name: res.result.last_name || null
      };
    }
  } catch (e) { }
  return { id: userId, username: null, first_name: "Unknown", last_name: null };
}

async function resolveUsername(username) {
  if (!username) return null;
  const clean = username.replace(/^@/, '').toLowerCase();
  try {
    const res = await telegram("getChat", { chat_id: `@${clean}` });
    if (res?.ok && res?.result) {
      return {
        id: res.result.id,
        username: res.result.username || clean,
        first_name: res.result.first_name || clean
      };
    }
  } catch (e) { }
  return null;
}

async function resolveUserFromArgs(env, args, msg) {
  // From reply
  if (msg.reply_to_message) {
    const repliedUser = msg.reply_to_message.from;
    return {
      id: repliedUser.id,
      username: repliedUser.username,
      first_name: repliedUser.first_name,
      last_name: repliedUser.last_name
    };
  }
  
  // From argument
  if (args.length > 0) {
    const arg = args[0].trim();
    
    // User ID
    if (/^-?\d+$/.test(arg)) {
      const targetId = parseInt(arg);
      const userInfo = await getUserInfo(targetId);
      return userInfo;
    }
    // Username
    else {
      const resolved = await resolveUsername(arg.startsWith('@') ? arg : '@' + arg);
      if (resolved) {
        return resolved;
      }
    }
  }
  
  return null;
}

// ---------- ADMIN GC HELPERS ----------
async function getAdminGc(env) {
  if (ADMIN_GC_ID && !ADMIN_GC_ID.startsWith("REPLACE")) {
    return { id: String(ADMIN_GC_ID), title: ADMIN_GC_TITLE };
  }
  const raw = await env.GLOBAL_BAN.get('admin_gc');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

async function isMemberOfAdminGc(env, userId) {
  const adminGc = await getAdminGc(env);
  if (!adminGc?.id) return false;
  try {
    const res = await telegram("getChatMember", { chat_id: adminGc.id, user_id: userId });
    if (res?.ok && res?.result) {
      return ["member", "administrator", "creator"].includes(res.result.status);
    }
  } catch (e) { }
  return false;
}

// ---------- REGISTERED ADMINS HELPERS ----------
async function getRegisteredAdmins(env) {
  const raw = await env.GLOBAL_BAN.get('registered_admins');
  if (!raw) return [];
  try {
    const admins = JSON.parse(raw);
    return Array.isArray(admins) ? admins : [];
  } catch (e) {
    return [];
  }
}

async function isRegisteredAdmin(env, userId) {
  const admins = await getRegisteredAdmins(env);
  return admins.some(admin => String(admin.id) === String(userId));
}

async function addRegisteredAdmin(env, userId, username, firstName) {
  const admins = await getRegisteredAdmins(env);
  
  // Check if already exists
  if (admins.some(admin => String(admin.id) === String(userId))) {
    return false;
  }
  
  admins.push({
    id: String(userId),
    username: username || null,
    first_name: firstName || "Unknown",
    added_at: Date.now()
  });
  
  await env.GLOBAL_BAN.put('registered_admins', JSON.stringify(admins));
  return true;
}

async function removeRegisteredAdmin(env, userId) {
  const admins = await getRegisteredAdmins(env);
  const initialLength = admins.length;
  
  const filtered = admins.filter(admin => String(admin.id) !== String(userId));
  
  if (filtered.length < initialLength) {
    await env.GLOBAL_BAN.put('registered_admins', JSON.stringify(filtered));
    return true;
  }
  
  return false;
}

// ---------- CALLBACK QUERY HANDLER ----------
async function handleCallbackQuery(env, callbackQuery) {
  const data = callbackQuery.data;
  const userId = callbackQuery.from.id;
  const msg = callbackQuery.message;
  
  console.log("Callback:", data, "from:", userId);
  
  // Answer callback
  await answerCallback(callbackQuery.id, "Processing...");
  
  if (!msg || !msg.chat) return new Response("OK");
  
  const chat = msg.chat;
  const chatId = chat.id;
  
  // Handle registration buttons
  if (data === "accept_group") {
    // Only super admin can accept group registration
    if (String(userId) !== String(SUPER_ADMIN_ID)) {
      await answerCallback(callbackQuery.id, "❌ Only bot super admin can accept group registration", true);
      return new Response("OK");
    }
    
    // Check if already registered
    const existing = await env.GLOBAL_BAN.get(`group:${chatId}`);
    if (existing) {
      await deleteMessage(chatId, msg.message_id);
      await sendMessage(chatId, "✅ This group is already registered!");
      return new Response("OK");
    }
    
    // Delete the button message first
    await deleteMessage(chatId, msg.message_id);
    
    // Show "processing pending" message
    const processingMsg = await sendMessage(chatId, "⏳ Chat in the group processing pending please wait...");
    
    // Register the group
    await env.GLOBAL_BAN.put(`group:${chatId}`, chat.title || "Unnamed Group");
    
    // Notify super admin
    await sendMessage(SUPER_ADMIN_ID, `✅ Group registered:\n${chat.title}\nID: ${chatId}\nBy: Owner (${userId})`);
    
    // Update processing message to success
    await editMessage(chatId, processingMsg.result.message_id, 
      `✅ Group Registered!\n\nName: ${chat.title}\nID: ${chatId}\n\nThis group is now part of the global ban system.`
    );
    
    return new Response("OK");
  }
  
  if (data === "reject_group") {
    // Only super admin can reject group registration
    if (String(userId) !== String(SUPER_ADMIN_ID)) {
      await answerCallback(callbackQuery.id, "❌ Only bot super admin can reject group registration", true);
      return new Response("OK");
    }
    
    // Delete the button message
    await deleteMessage(chatId, msg.message_id);
    
    // Bot leaves the group
    await telegram("leaveChat", { chat_id: chatId });
    
    await sendMessage(chatId, "👋 Bot has left the group.");
    return new Response("OK");
  }
  
  if (data === "confirm_unregister") {
    const admin = await isAdmin(chatId, userId);
    if (!admin) {
      await answerCallback(callbackQuery.id, "❌ Only admins can unregister", true);
      return new Response("OK");
    }
    
    await env.GLOBAL_BAN.delete(`group:${chatId}`);
    await editMessage(chatId, msg.message_id, "✅ Group unregistered successfully!");
    
    // Notify super admin
    await sendMessage(SUPER_ADMIN_ID, `❌ Group unregistered:\n${chat.title}\nID: ${chatId}`);
    
    return new Response("OK");
  }
  
  return new Response("OK");
}

// ---------- BOT ADDED TO GROUP ----------
async function handleMyChatMember(env, myChatMember) {
  const chat = myChatMember.chat;
  const newStatus = myChatMember.new_chat_member.status;
  
  console.log("Bot chat member update:", chat.id, newStatus);
  
  if (chat.type === "private") return new Response("OK");
  
  // Bot was added
  if (["member", "administrator"].includes(newStatus)) {
    const isRegistered = await env.GLOBAL_BAN.get(`group:${chat.id}`);
    
    const keyboard = {
      inline_keyboard: [
        [
          { text: "✅ Accept", callback_data: "accept_group" },
          { text: "❌ Reject", callback_data: "reject_group" }
        ]
      ]
    };
    
    const welcomeText = `👋 Hi! I've been added to ${chat.title || "this group"}!\n\n` +
      `I'm a Global Ban Bot. I can help you ban users across multiple groups.\n\n` +
      `Would you like to register this group to the global ban system?\n\n` +
      `Note: Only the super admin can accept or reject registration.`;
    
    await sendMessage(chat.id, welcomeText, keyboard);
    
    // Also notify super admin
    const notifyText = `🤖 Bot added to group:\n\nName: ${chat.title}\nID: ${chat.id}\nStatus: ${isRegistered ? "Already registered" : "Pending registration"}`;
    await sendMessage(SUPER_ADMIN_ID, notifyText);
  }
  
  return new Response("OK");
}

// ---------- /START COMMAND ----------
async function handleStart(env, chat, user) {
  // In private chat
  if (chat.type === "private") {
    await sendMessage(chat.id, 
      "👋 Welcome to Global Ban Bot!\n\n" +
      "I'll help you manage global bans and mutes across multiple Telegram groups.\n\n" +
      "Commands:\n" +
      "/admin - Manage admins (super admin only)\n" +
      "/list_admins - List registered admins\n" +
      "/globan - Ban user globally (admins only)\n" +
      "/mute - Mute user globally with duration (admins only)\n" +
      "/unmute - Unmute user globally (admins only)\n" +
      "/list - List registered groups\n\n" +
      "Mute Duration Format:\n" +
      "• 30s - 30 seconds\n" +
      "• 5m - 5 minutes\n" +
      "• 2h - 2 hours\n" +
      "• 1day - 1 day\n" +
      "• 1day 20hr 30s - 1 day, 20 hours, 30 seconds"
    );
    return new Response("OK");
  }
  
  // In group - just welcome
  const isRegistered = await env.GLOBAL_BAN.get(`group:${chat.id}`);
  
  if (isRegistered) {
    await sendMessage(chat.id, `👋 Hi! I'm active in this group.`);
  } else {
    const keyboard = {
      inline_keyboard: [
        [
          { text: "✅ Register Group", callback_data: "accept_group" }
        ]
      ]
    };
    await sendMessage(chat.id, 
      `👋 Hi! I'm a Global Ban Bot.\n\n` +
      `This group is not registered yet. Would you like to join the global ban system?\n\n` +
      `Note: Only the super admin can accept registration.`,
      keyboard
    );
  }
  
  return new Response("OK");
}

// ---------- /REGISTER COMMAND ----------
async function handleRegister(env, chat, user, args) {
  // Only works in private chat with super admin
  if (chat.type !== "private") {
    await sendMessage(chat.id, "❌ /register only works via DM to bot.");
    return new Response("OK");
  }
  
  // Only super admin
  if (String(user.id) !== String(SUPER_ADMIN_ID)) {
    await sendMessage(chat.id, "❌ Only bot admin can register groups.");
    return new Response("OK");
  }
  
  // Need group ID as argument
  if (args.length === 0) {
    await sendMessage(chat.id, "Usage: /register <group_id>\n\nExample: /register -1001234567890");
    return new Response("OK");
  }
  
  const groupId = args[0];
  
  // Validate group ID
  if (!/^-?\d+$/.test(groupId)) {
    await sendMessage(chat.id, "Invalid group ID. Use numeric format like: -1001234567890");
    return new Response("OK");
  }
  
  // Get group info
  const groupInfo = await telegram("getChat", { chat_id: groupId });
  
  if (!groupInfo?.ok) {
    await sendMessage(chat.id, "❌ Could not find group. Make sure the bot is in the group.");
    return new Response("OK");
  }
  
  // Register
  await env.GLOBAL_BAN.put(`group:${groupId}`, groupInfo.result.title || "Unnamed Group");
  
  await sendMessage(chat.id, `✅ Group registered!\n\nName: ${groupInfo.result.title}\nID: ${groupId}`);
  
  // Also notify in the group
  try {
    await sendMessage(groupId, "✅ This group has been registered to the global ban system by the bot admin.");
  } catch (e) { }
  
  return new Response("OK");
}

// ---------- /UNREGISTER COMMAND ----------
async function handleUnregister(env, chat, user) {
  if (chat.type === "private") {
    await sendMessage(chat.id, "❌ Use this in groups where the bot is present.");
    return new Response("OK");
  }
  
  const admin = await isAdmin(chat.id, user.id);
  if (!admin) {
    await sendMessage(chat.id, "❌ Only admins can unregister.");
    return new Response("OK");
  }
  
  const keyboard = {
    inline_keyboard: [
      [{ text: "✅ Yes, Unregister", callback_data: "confirm_unregister" }]
    ]
  };
  
  await sendMessage(chat.id, 
    `⚠️ Are you sure you want to unregister this group from the global ban system?`,
    keyboard
  );
  
  return new Response("OK");
}

// ---------- /LIST COMMAND ----------
async function handleList(env, chatId) {
  const list = await env.GLOBAL_BAN.list({ prefix: "group:" });
  
  if (!list.keys || list.keys.length === 0) {
    await sendMessage(chatId, "No groups registered.");
    return new Response("OK");
  }
  
  let text = "📋 Registered Groups:\n\n";
  for (const key of list.keys) {
    const title = await env.GLOBAL_BAN.get(key.name);
    const id = key.name.replace("group:", "");
    text += `• ${title}\n  ID: ${id}\n\n`;
  }
  
  await sendMessage(chatId, text);
  return new Response("OK");
}

// ---------- /SET_ADMINGC ----------
async function handleSetAdminGc(env, chat, user) {
  if (chat.type === "private") {
    await sendMessage(chat.id, "❌ Use this in groups.");
    return new Response("OK");
  }
  
  const admin = await isAdmin(chat.id, user.id);
  if (!admin) {
    await sendMessage(chat.id, "❌ Only admins can set admin GC.");
    return new Response("OK");
  }
  
  await env.GLOBAL_BAN.put('admin_gc', JSON.stringify({ id: String(chat.id), title: chat.title || '' }));
  await sendMessage(chat.id, "✅ This group is now the admin GC.");
  return new Response("OK");
}

async function handleUnsetAdminGc(env, chat, user) {
  const admin = await isAdmin(chat.id, user.id);
  if (!admin) {
    await sendMessage(chat.id, "❌ Only admins can unset admin GC.");
    return new Response("OK");
  }
  
  await env.GLOBAL_BAN.delete('admin_gc');
  await sendMessage(chat.id, "✅ Admin GC removed.");
  return new Response("OK");
}

// ---------- /ADMIN COMMAND (Super Admin Only) ----------
async function handleAdmin(env, chat, user, args) {
  // Only super admin can use this command
  if (String(user.id) !== String(SUPER_ADMIN_ID)) {
    await sendMessage(chat.id, "❌ Only super admin can use this command.");
    return new Response("OK");
  }
  
  // Show usage if no arguments
  if (args.length === 0) {
    const usage = `👮 /admin - Admin Management\n\n` +
      `Usage:\n` +
      `/admin add @username - Add admin (must be in admin group)\n` +
      `/admin add 123456789 - Add admin by ID\n` +
      `/admin remove @username - Remove admin\n` +
      `/admin remove 123456789 - Remove admin by ID\n` +
      `/admin list - List all registered admins\n\n` +
      `Note: New admins will be automatically added to the admin group if they're not already members.`;
    
    await sendMessage(chat.id, usage);
    return new Response("OK");
  }
  
  const action = args[0].toLowerCase();
  const targetArg = args.slice(1).join(" ");
  
  if (action === "add") {
    if (!targetArg) {
      await sendMessage(chat.id, "Usage: /admin add @username or /admin add 123456789");
      return new Response("OK");
    }
    
    // Resolve user
    let targetUser = null;
    let targetId = null;
    
    if (/^-?\d+$/.test(targetArg)) {
      targetId = parseInt(targetArg);
      targetUser = await getUserInfo(targetId);
    } else {
      targetUser = await resolveUsername(targetArg.startsWith('@') ? targetArg : '@' + targetArg);
      if (targetUser) {
        targetId = targetUser.id;
      }
    }
    
    if (!targetId) {
      await sendMessage(chat.id, "❌ User not found. Make sure the username/ID is correct.");
      return new Response("OK");
    }
    
    // Check if user is member of admin group
    const adminGc = await getAdminGc(env);
    let isMember = false;
    
    if (adminGc?.id) {
      isMember = await isMemberOfAdminGc(env, targetId);
      
      // If not member, try to add them
      if (!isMember) {
        const invited = await inviteUserToChat(adminGc.id, targetId);
        if (invited) {
          await sendMessage(chat.id, `✅ User ${targetUser.username ? '@' + targetUser.username : targetUser.first_name} has been added to the admin group.`);
          isMember = true;
        } else {
          await sendMessage(chat.id, `⚠️ Could not add user to admin group. Please add them manually first.`);
        }
      }
    } else {
      await sendMessage(chat.id, "⚠️ No admin group configured. Please set admin group first with /set_admingc");
      return new Response("OK");
    }
    
    // Add to registered admins
    const added = await addRegisteredAdmin(env, targetId, targetUser.username, targetUser.first_name);
    
    if (added) {
      const adminMsg = `✅ Admin Added\n\n` +
        `👤 User: ${targetUser.username ? '@' + targetUser.username : targetUser.first_name}\n` +
        `🆔 ID: ${targetId}\n` +
        `👥 Admin Group: ${isMember ? 'Yes' : 'No'}\n` +
        `➕ Added by: @${user.username || user.first_name}`;
      
      await sendMessage(chat.id, adminMsg);
      
      // Also notify in admin group
      await sendMessage(adminGc.id, `👮 New Admin Registered\n\n` +
        `User: ${targetUser.username ? '@' + targetUser.username : targetUser.first_name}\n` +
        `ID: ${targetId}\n` +
        `Added by: @${user.username || user.first_name}`);
    } else {
      await sendMessage(chat.id, "❌ User is already a registered admin.");
    }
    
    return new Response("OK");
  }
  
  if (action === "remove" || action === "delete") {
    if (!targetArg) {
      await sendMessage(chat.id, "Usage: /admin remove @username or /admin remove 123456789");
      return new Response("OK");
    }
    
    // Resolve user
    let targetId = null;
    
    if (/^-?\d+$/.test(targetArg)) {
      targetId = parseInt(targetArg);
    } else {
      const targetUser = await resolveUsername(targetArg.startsWith('@') ? targetArg : '@' + targetArg);
      if (targetUser) {
        targetId = targetUser.id;
      }
    }
    
    if (!targetId) {
      await sendMessage(chat.id, "❌ User not found.");
      return new Response("OK");
    }
    
    const removed = await removeRegisteredAdmin(env, targetId);
    
    if (removed) {
      const adminGc = await getAdminGc(env);
      
      await sendMessage(chat.id, `✅ Admin removed!\n\n🆔 ID: ${targetId}`);
      
      // Notify in admin group
      if (adminGc?.id) {
        await sendMessage(adminGc.id, `👮 Admin Removed\n\nID: ${targetId}\nRemoved by: @${user.username || user.first_name}`);
      }
    } else {
      await sendMessage(chat.id, "❌ User is not a registered admin.");
    }
    
    return new Response("OK");
  }
  
  if (action === "list") {
    return await handleListAdmins(env, chat.id);
  }
  
  // Unknown action
  await sendMessage(chat.id, "Unknown action. Use: add, remove, or list");
  return new Response("OK");
}

// ---------- /LIST_ADMINS COMMAND ----------
async function handleListAdmins(env, chatId) {
  const admins = await getRegisteredAdmins(env);
  const adminGc = await getAdminGc(env);
  
  if (admins.length === 0) {
    await sendMessage(chatId, "No registered admins.");
    return new Response("OK");
  }
  
  let text = "👮 Registered Admins:\n\n";
  
  for (const admin of admins) {
    const isMember = adminGc?.id ? await isMemberOfAdminGc(env, admin.id) : false;
    const status = isMember ? "✅" : "❌";
    
    text += `${status} `;
    if (admin.username) {
      text += `@${admin.username}`;
    } else {
      text += admin.first_name || "Unknown";
    }
    text += `\n🆔 ID: ${admin.id}\n\n`;
  }
  
  await sendMessage(chatId, text);
  return new Response("OK");
}

// ---------- MUTE FUNCTIONS ----------

// Parse duration string like "1day 20hr 30s" or "1d 20h 30s"
function parseDuration(durationStr) {
  if (!durationStr) return null;
  
  const regex = /(\d+)\s*(s|sec|seconds?|m|min|minutes?|h|hr|hours?|d|days?)/gi;
  let totalSeconds = 0;
  let match;
  
  while ((match = regex.exec(durationStr)) !== null) {
    const value = parseInt(match[1]);
    const unit = match[2].toLowerCase();
    
    if (unit.startsWith('s')) {
      totalSeconds += value;
    } else if (unit.startsWith('m')) {
      totalSeconds += value * 60;
    } else if (unit.startsWith('h')) {
      totalSeconds += value * 3600;
    } else if (unit.startsWith('d')) {
      totalSeconds += value * 86400;
    }
  }
  
  return totalSeconds > 0 ? totalSeconds : null;
}

// Format duration for display
function formatDuration(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  
  let parts = [];
  if (days > 0) parts.push(`${days}day`);
  if (hours > 0) parts.push(`${hours}hr`);
  if (minutes > 0) parts.push(`${minutes}min`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs}s`);
  
  return parts.join(' ');
}

// Get muted users from KV
async function getMutedUsers(env) {
  const raw = await env.GLOBAL_BAN.get('muted_users');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (e) {
    return {};
  }
}

// Save muted users to KV
async function saveMutedUsers(env, mutedUsers) {
  await env.GLOBAL_BAN.put('muted_users', JSON.stringify(mutedUsers));
}

// Add mute record
async function addMute(env, userId, durationSeconds, reason, mutedBy, groupId, groupTitle) {
  const mutedUsers = await getMutedUsers(env);
  const expiryTime = Date.now() + (durationSeconds * 1000);
  
  mutedUsers[String(userId)] = {
    id: userId,
    expiry: expiryTime,
    reason: reason || 'No reason',
    mutedBy: mutedBy,
    groupId: groupId,
    groupTitle: groupTitle,
    duration: durationSeconds,
    mutedAt: Date.now()
  };
  
  await saveMutedUsers(env, mutedUsers);
}

// Remove mute record
async function removeMute(env, userId) {
  const mutedUsers = await getMutedUsers(env);
  if (mutedUsers[String(userId)]) {
    delete mutedUsers[String(userId)];
    await saveMutedUsers(env, mutedUsers);
    return true;
  }
  return false;
}

// Check if user is muted and get mute info
async function getMuteInfo(env, userId) {
  const mutedUsers = await getMutedUsers(env);
  const mute = mutedUsers[String(userId)];
  
  if (!mute) return null;
  
  // Check if expired
  if (Date.now() > mute.expiry) {
    delete mutedUsers[String(userId)];
    await saveMutedUsers(env, mutedUsers);
    return null;
  }
  
  return mute;
}

// Check if user is currently muted
async function isMuted(env, userId) {
  const muteInfo = await getMuteInfo(env, userId);
  return muteInfo !== null;
}

// Clean up expired mutes (call this periodically)
async function cleanupExpiredMutes(env) {
  const mutedUsers = await getMutedUsers(env);
  let changed = false;
  const now = Date.now();
  
  for (const userId in mutedUsers) {
    if (mutedUsers[userId].expiry < now) {
      delete mutedUsers[userId];
      changed = true;
    }
  }
  
  if (changed) {
    await saveMutedUsers(env, mutedUsers);
  }
}

// ---------- /MUTE COMMAND ----------
async function handleMute(env, chat, user, msg, args) {
  console.log("Mute command");
  
  // Only in groups
  if (chat.type !== "group" && chat.type !== "supergroup") {
    await sendMessage(chat.id, "❌ This command only works in groups.");
    return new Response("OK");
  }

  // Check admin group membership
  const adminGc = await getAdminGc(env);
  
  if (adminGc?.id) {
    const isMemberOfAdminGroup = await isMemberOfAdminGc(env, user.id);
    
    if (!isMemberOfAdminGroup) {
      await sendMessage(chat.id, "❌ You must be a member of the admin group to use this command.");
      return new Response("OK");
    }
  } else {
    const isSuper = String(user.id) === String(SUPER_ADMIN_ID);
    if (!isSuper) {
      await sendMessage(chat.id, "❌ No admin group configured. Contact super admin.");
      return new Response("OK");
    }
  }

  // Get target user
  const targetInfo = await resolveUserFromArgs(env, args, msg);
  
  if (!targetInfo || !targetInfo.id) {
    await sendMessage(chat.id, "❌ User not found.\n\nUsage: /mute @username 1day 20hr 30s\n/mute 123456789 1d\nOr reply to user and use /mute 1day 20hr 30s\n\nDuration format examples:\n• 30s - 30 seconds\n• 5m - 5 minutes\n• 2h - 2 hours\n• 1day - 1 day\n• 1day 20hr 30s - 1 day, 20 hours, 30 seconds");
    return new Response("OK");
  }

  // Don't mute yourself
  if (String(targetInfo.id) === String(user.id)) {
    await sendMessage(chat.id, "❌ You cannot mute yourself.");
    return new Response("OK");
  }

  // Don't mute super admin
  if (String(targetInfo.id) === String(SUPER_ADMIN_ID)) {
    await sendMessage(chat.id, "❌ Cannot mute super admin.");
    return new Response("OK");
  }

  // Get duration from args (remaining args after user)
  const userArgIndex = args.findIndex((arg, idx) => {
    if (idx === 0) return false;
    const argClean = arg.replace(/^@/, '').toLowerCase();
    const targetClean = targetInfo.username ? targetInfo.username.toLowerCase() : String(targetInfo.id);
    return argClean === targetClean || arg === String(targetInfo.id);
  });
  
  const durationArgs = userArgIndex >= 0 ? args.slice(userArgIndex + 1) : args.slice(1);
  const durationStr = durationArgs.join(" ");
  
  if (!durationStr) {
    await sendMessage(chat.id, "❌ Please specify duration.\n\nUsage: /mute @username 1day 20hr 30s\n/mute 123456789 1d\n\nDuration format examples:\n• 30s - 30 seconds\n• 5m - 5 minutes\n• 2h - 2 hours\n• 1day - 1 day\n• 1day 20hr 30s - 1 day, 20 hours, 30 seconds");
    return new Response("OK");
  }

  const durationSeconds = parseDuration(durationStr);
  
  if (!durationSeconds || durationSeconds < 5) {
    await sendMessage(chat.id, "❌ Invalid duration. Minimum is 5 seconds.\n\nExamples:\n• 30s - 30 seconds\n• 5m - 5 minutes\n• 2h - 2 hours\n• 1day - 1 day\n• 1day 20hr 30s");
    return new Response("OK");
  }

  const botId = await getBotId();
  
  // Restrict user in current group
  try {
    const restrictResult = await telegram("restrictChatMember", {
      chat_id: chat.id,
      user_id: targetInfo.id,
      until_date: Math.floor((Date.now() + durationSeconds * 1000) / 1000),
      can_send_messages: false,
      can_send_media_messages: false,
      can_send_other_messages: false,
      can_add_web_page_previews: false
    });
    
    if (!restrictResult?.ok) {
      await sendMessage(chat.id, `❌ Could not mute user in this group: ${restrictResult?.description || 'Error'}`);
      return new Response("OK");
    }
  } catch (e) {
    await sendMessage(chat.id, "❌ Error restricting user. Make sure bot has permission to restrict members.");
    return new Response("OK");
  }

  // Save mute record
  await addMute(
    env,
    targetInfo.id,
    durationSeconds,
    "No reason",
    user.username || user.first_name,
    chat.id,
    chat.title
  );

  // Also restrict in all registered groups
  const list = await env.GLOBAL_BAN.list({ prefix: "group:" });
  let successCount = 1; // Current group
  let failedCount = 0;
  
  for (const key of list.keys) {
    const groupId = key.name.replace('group:', '');
    
    // Skip current group (already done)
    if (String(groupId) === String(chat.id)) continue;
    
    try {
      const botMember = await telegram("getChatMember", { chat_id: groupId, user_id: botId });
      if (!botMember?.ok || !["administrator", "creator"].includes(botMember.result?.status)) {
        failedCount++;
        continue;
      }
      
      await telegram("restrictChatMember", {
        chat_id: groupId,
        user_id: targetInfo.id,
        until_date: Math.floor((Date.now() + durationSeconds * 1000) / 1000),
        can_send_messages: false,
        can_send_media_messages: false,
        can_send_other_messages: false,
        can_add_web_page_previews: false
      });
      
      successCount++;
    } catch (e) {
      failedCount++;
    }
  }

  // Format display names
  let displayUser = targetInfo?.username ? `@${targetInfo.username}` : targetInfo?.first_name || "Unknown";
  let displayBy = user.username ? `@${user.username}` : user.first_name || "Admin";
  const formattedDuration = formatDuration(durationSeconds);

  // Log to admin group
  if (adminGc?.id) {
    let adminMsg = `🔇 GLOBAL MUTE\n\n`;
    adminMsg += `👤 User: ${displayUser}\n`;
    adminMsg += `🆔 ID: ${targetInfo.id}\n`;
    adminMsg += `⏱️ Duration: ${formattedDuration}\n`;
    adminMsg += `👮 By: ${displayBy}\n`;
    adminMsg += `📍 From: ${chat.title || chat.id}\n\n`;
    adminMsg += `✅ Applied in: ${successCount} groups\n`;
    adminMsg += `❌ Failed: ${failedCount} groups`;
    
    await sendMessage(adminGc.id, adminMsg);
  }

  // Confirm in group
  let confirmMsg = `🔇 User Muted\n\n`;
  confirmMsg += `👤 User: ${displayUser}\n`;
  confirmMsg += `🆔 ID: ${targetInfo.id}\n`;
  confirmMsg += `⏱️ Duration: ${formattedDuration}\n`;
  confirmMsg += `✅ Success: ${successCount} groups\n`;
  confirmMsg += `❌ Failed: ${failedCount} groups`;
  
  await sendMessage(chat.id, confirmMsg);
  
  return new Response("OK");
}

// ---------- /UNMUTE COMMAND ----------
async function handleUnmute(env, chat, user, msg, args) {
  console.log("Unmute command");
  
  // Only in groups
  if (chat.type !== "group" && chat.type !== "supergroup") {
    await sendMessage(chat.id, "❌ This command only works in groups.");
    return new Response("OK");
  }

  // Check admin group membership
  const adminGc = await getAdminGc(env);
  
  if (adminGc?.id) {
    const isMemberOfAdminGroup = await isMemberOfAdminGc(env, user.id);
    
    if (!isMemberOfAdminGroup) {
      await sendMessage(chat.id, "❌ You must be a member of the admin group to use this command.");
      return new Response("OK");
    }
  } else {
    const isSuper = String(user.id) === String(SUPER_ADMIN_ID);
    if (!isSuper) {
      await sendMessage(chat.id, "❌ No admin group configured. Contact super admin.");
      return new Response("OK");
    }
  }

  // Get target user
  const targetInfo = await resolveUserFromArgs(env, args, msg);
  
  if (!targetInfo || !targetInfo.id) {
    await sendMessage(chat.id, "❌ User not found.\n\nUsage: /unmute @username\n/unmute 123456789\nOr reply to user and use /unmute");
    return new Response("OK");
  }

  const botId = await getBotId();
  
  // Remove restrictions in current group
  try {
    await telegram("restrictChatMember", {
      chat_id: chat.id,
      user_id: targetInfo.id,
      can_send_messages: true,
      can_send_media_messages: true,
      can_send_other_messages: true,
      can_add_web_page_previews: true
    });
  } catch (e) {
    // Ignore errors - user might not be restricted
  }

  // Remove restrictions in all registered groups
  const list = await env.GLOBAL_BAN.list({ prefix: "group:" });
  let successCount = 0;
  let failedCount = 0;
  
  for (const key of list.keys) {
    const groupId = key.name.replace('group:', '');
    
    // Skip current group (already done)
    if (String(groupId) === String(chat.id)) continue;
    
    try {
      const botMember = await telegram("getChatMember", { chat_id: groupId, user_id: botId });
      if (!botMember?.ok || !["administrator", "creator"].includes(botMember.result?.status)) {
        failedCount++;
        continue;
      }
      
      await telegram("restrictChatMember", {
        chat_id: groupId,
        user_id: targetInfo.id,
        can_send_messages: true,
        can_send_media_messages: true,
        can_send_other_messages: true,
        can_add_web_page_previews: true
      });
      
      successCount++;
    } catch (e) {
      failedCount++;
    }
  }

  // Remove mute record
  const wasMuted = await removeMute(env, targetInfo.id);

  // Format display names
  let displayUser = targetInfo?.username ? `@${targetInfo.username}` : targetInfo?.first_name || "Unknown";

  // Log to admin group
  if (adminGc?.id) {
    let adminMsg = `🔊 GLOBAL UNMUTE\n\n`;
    adminMsg += `👤 User: ${displayUser}\n`;
    adminMsg += `🆔 ID: ${targetInfo.id}\n`;
    adminMsg += `👮 By: ${user.username || user.first_name}\n`;
    adminMsg += `📍 From: ${chat.title || chat.id}\n\n`;
    adminMsg += wasMuted ? `✅ Mute record removed\n` : `ℹ️ No active mute record found\n`;
    adminMsg += `✅ Unrestricted in: ${successCount} groups\n`;
    adminMsg += `❌ Failed: ${failedCount} groups`;
    
    await sendMessage(adminGc.id, adminMsg);
  }

  // Confirm in group
  let confirmMsg = `🔊 User Unmuted\n\n`;
  confirmMsg += `👤 User: ${displayUser}\n`;
  confirmMsg += `🆔 ID: ${targetInfo.id}\n`;
  confirmMsg += wasMuted ? `✅ Mute record removed\n` : `ℹ️ No active mute record found\n`;
  confirmMsg += `✅ Success: ${successCount} groups\n`;
  confirmMsg += `❌ Failed: ${failedCount} groups`;
  
  await sendMessage(chat.id, confirmMsg);
  
  return new Response("OK");
}

// ---------- GLOBAL BAN ----------
async function handleGlobalBan(env, chat, user, msg, args) {
  console.log("Global ban command");
  
  // Only in groups
  if (chat.type !== "group" && chat.type !== "supergroup") {
    await sendMessage(chat.id, "❌ This command only works in groups.");
    return new Response("OK");
  }

  // ALWAYS check if user is member of admin GC (for all users including super admin)
  const adminGc = await getAdminGc(env);
  
  if (adminGc?.id) {
    const isMemberOfAdminGroup = await isMemberOfAdminGc(env, user.id);
    
    if (!isMemberOfAdminGroup) {
      await sendMessage(chat.id, "❌ You must be a member of the admin group to use this command.");
      return new Response("OK");
    }
  } else {
    // If no admin GC configured, only super admin can use
    const isSuper = String(user.id) === String(SUPER_ADMIN_ID);
    if (!isSuper) {
      await sendMessage(chat.id, "❌ No admin group configured. Contact super admin.");
      return new Response("OK");
    }
  }

  // Get target user
  const targetInfo = await resolveUserFromArgs(env, args, msg);
  
  if (!targetInfo || !targetInfo.id) {
    await sendMessage(chat.id, "❌ User not found.\n\nUsage: /globan @username\n/globan 123456789\nOr reply to user and use /globan");
    return new Response("OK");
  }

  const targetId = targetInfo.id;

  // Get registered groups
  const list = await env.GLOBAL_BAN.list({ prefix: "group:" });
  
  if (!list.keys || list.keys.length === 0) {
    await sendMessage(chat.id, "❌ No groups registered.");
    return new Response("OK");
  }

  // Ban (not remove - using banChatMember)
  const botId = await getBotId();
  let successCount = 0;
  let failedCount = 0;
  let successGroups = [];
  let failedGroups = [];
  
  for (const key of list.keys) {
    const groupId = key.name.replace('group:', '');
    const groupTitle = await env.GLOBAL_BAN.get(key.name);
    
    try {
      // Check bot is admin
      const botMember = await telegram("getChatMember", { chat_id: groupId, user_id: botId });
      if (!botMember?.ok || !["administrator", "creator"].includes(botMember.result?.status)) {
        failedCount++;
        failedGroups.push({ title: groupTitle, reason: "Bot not admin" });
        continue;
      }
      
      // Ban user (permanent ban, not kick/remove)
      const banResult = await telegram("banChatMember", { chat_id: groupId, user_id: targetId });
      
      if (banResult?.ok) {
        successCount++;
        successGroups.push(groupTitle);
      } else {
        failedCount++;
        failedGroups.push({ title: groupTitle, reason: banResult?.description || "Failed" });
      }
    } catch (e) {
      failedCount++;
      failedGroups.push({ title: groupTitle, reason: "Error" });
    }
  }

  // Format display names
  let displayUser = targetInfo?.username ? `@${targetInfo.username}` : targetInfo?.first_name || "Unknown";
  let displayBy = user.username ? `@${user.username}` : user.first_name || "Admin";

  // Log to admin group with full details (username and ID)
  if (adminGc?.id) {
    let adminMsg = `🚫 GLOBAL BAN\n\n`;
    adminMsg += `👤 User: ${displayUser}\n`;
    adminMsg += `🆔 ID: ${targetId}\n`;
    adminMsg += `👮 By: ${displayBy}\n`;
    adminMsg += `📍 From: ${chat.title || chat.id}\n\n`;
    adminMsg += `✅ Banned In (${successCount}):\n`;
    adminMsg += successGroups.length ? successGroups.map(g => `• ${g}`).join('\n') : "None\n";
    adminMsg += `\n❌ Failed (${failedCount}):\n`;
    adminMsg += failedGroups.length ? failedGroups.map(g => `• ${g.title} - ${g.reason}`).join('\n') : "None";
    
    await sendMessage(adminGc.id, adminMsg);
  }

  // Confirm in group
  let confirmMsg = `🚫 Global Ban\n\n`;
  confirmMsg += `👤 User: ${displayUser}\n`;
  confirmMsg += `🆔 ID: ${targetId}\n`;
  confirmMsg += `✅ Success: ${successCount} groups\n`;
  confirmMsg += `❌ Failed: ${failedCount} groups`;
  
  await sendMessage(chat.id, confirmMsg);
  
  return new Response("OK");
}

/* End */
