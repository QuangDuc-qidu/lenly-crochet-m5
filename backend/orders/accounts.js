const { createHash, randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const { OrderError, cleanText, emailValue, phoneValue } = require("./validation");
const { orderItems, publicOrder } = require("./service");

const passwordHash = promisify(scrypt);
const cookieOptions = req => ({
  httpOnly: true, sameSite: "lax", path: "/", secure: req.secure || process.env.M3_SECURE_COOKIES === "1",
});
const tokenHash = token => createHash("sha256").update(token).digest("hex");
const tokenFrom = req => req.headers.cookie?.match(/(?:^|;\s*)lenly_account=([a-f0-9]{64})(?:;|$)/)?.[1];
const publicAccount = row => ({ id: row.id, email: row.email, name: row.display_name, role: row.role });

function requirePassword(value) {
  if (typeof value !== "string" || value.length < 10 || value.length > 128) {
    throw new OrderError(400, "INVALID_PASSWORD", "Mật khẩu cần từ 10 đến 128 ký tự.");
  }
}

function createAccounts(pool) {
  async function current(req) {
    const token = tokenFrom(req);
    if (!token) return null;
    const { rows: [account] } = await pool.query(
      "SELECT a.* FROM shop_sessions s JOIN shop_accounts a ON a.id = s.account_id "
      + "WHERE s.token_hash = $1 AND s.expires_at > now() AND a.active", [tokenHash(token)],
    );
    return account ? publicAccount(account) : null;
  }

  async function clear(req, res) {
    const token = tokenFrom(req);
    if (token) await pool.query("DELETE FROM shop_sessions WHERE token_hash = $1", [tokenHash(token)]);
    res.clearCookie("lenly_account", cookieOptions(req));
  }

  async function start(req, res, account) {
    await clear(req, res);
    const token = randomBytes(32).toString("hex");
    await pool.query("INSERT INTO shop_sessions(token_hash,account_id) VALUES($1,$2)", [tokenHash(token), account.id]);
    res.cookie("lenly_account", token, { ...cookieOptions(req), maxAge: 8 * 60 * 60 * 1000 });
    return publicAccount(account);
  }

  async function register(req, res) {
    const email = emailValue(req.body?.email);
    const name = cleanText(req.body?.name);
    const password = req.body?.password;
    if (!email || name.length < 2 || name.length > 100) {
      throw new OrderError(400, "INVALID_ACCOUNT", "Vui lòng nhập tên và email hợp lệ.");
    }
    requirePassword(password);
    const salt = randomBytes(16).toString("hex");
    const hash = (await passwordHash(password, salt, 64)).toString("hex");
    const { rows: [account] } = await pool.query(
      "INSERT INTO shop_accounts(email,display_name,password_hash) VALUES($1,$2,$3) "
      + "ON CONFLICT (email) DO NOTHING RETURNING *", [email, name, salt + ":" + hash],
    );
    if (!account) throw new OrderError(409, "ACCOUNT_EXISTS", "Email này đã được sử dụng.");
    return start(req, res, account);
  }

  const failed = new Map();
  async function login(req, res) {
    const email = emailValue(req.body?.email);
    const password = req.body?.password;
    const now = Date.now();
    const source = req.ip ?? "unknown";
    for (const [key, value] of failed) if (value.until <= now) failed.delete(key);
    const entry = failed.get(source);
    if (entry?.count >= 5) throw new OrderError(429, "LOGIN_LIMITED", "Vui lòng thử lại sau 15 phút.");
    const { rows: [account] } = await pool.query("SELECT * FROM shop_accounts WHERE email = $1", [email]);
    const [salt, hex] = account?.password_hash.split(":") ?? ["0".repeat(32), "0".repeat(128)];
    const value = typeof password === "string" && password.length <= 128 ? password : "";
    const actual = await passwordHash(value, salt, 64);
    if (!account?.active || !timingSafeEqual(actual, Buffer.from(hex, "hex"))) {
      failed.set(source, { count: (entry?.count ?? 0) + 1, until: entry?.until ?? now + 900_000 });
      throw new OrderError(401, "LOGIN_FAILED", "Email hoặc mật khẩu không đúng.");
    }
    failed.delete(source);
    return start(req, res, account);
  }

  async function profile(account, body) {
    const name = cleanText(body?.name);
    if (name.length < 2 || name.length > 100) throw new OrderError(400, "INVALID_NAME", "Tên không hợp lệ.");
    const { rows: [row] } = await pool.query(
      "UPDATE shop_accounts SET display_name = $2 WHERE id = $1 RETURNING *", [account.id, name],
    );
    return publicAccount(row);
  }

  async function addresses(account) {
    return (await pool.query("SELECT * FROM shop_addresses WHERE account_id = $1 ORDER BY id", [account.id])).rows;
  }

  async function address(account, body) {
    const areaId = cleanText(body?.areaId);
    const recipient = cleanText(body?.recipient);
    const phone = phoneValue(body?.phone);
    const addressText = cleanText(body?.address);
    if (recipient.length < 2 || !phone || addressText.length < 5 || addressText.length > 250 || recipient.length > 100) {
      throw new OrderError(400, "INVALID_ADDRESS", "Vui lòng kiểm tra người nhận và địa chỉ.");
    }
    const { rows: [row] } = await pool.query(
      "INSERT INTO shop_addresses(account_id,area_id,recipient,phone,address) "
      + "SELECT $1,id,$3,$4,$5 FROM cod_shipping_areas WHERE id = $2 AND is_active RETURNING *",
      [account.id, areaId, recipient, phone, addressText],
    );
    if (!row) throw new OrderError(400, "INVALID_AREA", "Khu vực giao không hợp lệ.");
    return row;
  }

  async function deleteAddress(account, body) {
    const id = String(body?.id ?? "");
    if (!/^[1-9][0-9]{0,17}$/.test(id)) throw new OrderError(400, "INVALID_ADDRESS", "Mã địa chỉ không hợp lệ.");
    const result = await pool.query("DELETE FROM shop_addresses WHERE id = $1 AND account_id = $2", [id, account.id]);
    if (!result.rowCount) throw new OrderError(404, "NOT_FOUND", "Không tìm thấy địa chỉ.");
    return { deleted: true };
  }

  async function history(account) {
    const { rows } = await pool.query("SELECT * FROM cod_orders WHERE account_id = $1 ORDER BY id DESC LIMIT 60", [account.id]);
    return Promise.all(rows.map(async row => publicOrder(row, await orderItems(pool, row.id))));
  }

  return { current, register, login, clear, profile, addresses, address, deleteAddress, history };
}

module.exports = { createAccounts };
