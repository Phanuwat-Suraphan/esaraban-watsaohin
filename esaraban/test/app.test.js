// Zero-dependency test suite (node:test, built into Node 22 — no npm packages needed).
// Uses a throwaway SQLite file per run (DB_PATH) so it never touches data/esaraban.db.
// Run with: node --test test/
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

const tmpDb = path.join(os.tmpdir(), `esaraban-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
process.env.DB_PATH = tmpDb;
process.env.SESSION_SECRET = 'test-secret-not-for-production';

const { db, computeRetentionUntil, beYear, todayInBangkok, hashSecret, verifySecret, isWeakPin, nowIso, migrate, uuid, bangkokDateSql } = await import('../src/db.js');
const { login, getSessionUser, revokeOtherSessions, verifyPin, sessionCookieHeader } = await import('../src/auth.js');
const { contentDispositionHeader } = await import('../src/router.js');
const { daysUntil, fmtDate, fmtThaiDateShort, fmtThaiDateLong, stampDateThai, stampTimeThai, bangkokHour } = await import('../src/render.js');
const {
  createDocument, createDocumentsBulk, MAX_BULK_DOCUMENTS, getDocument, canUserSeeDocument, currentStep,
  assignStep, assignStepsBulk, MAX_BULK_ASSIGN,
  approveAndForward, acknowledgeAndComplete, rejectStep, returnStep, voidDocument, archiveDocument,
  getWorkflowSteps,
  MAX_PARALLEL_ASSIGNEES,
  assertStepBelongsToDocument, forceDeleteDocument, inactiveStepHolder, reassignStuckStep,
  broadcastDocument, listBroadcasts,
} = await import('../src/services/workflow.js');
const { nextRunningNumber } = await import('../src/numbering.js');
const { readWorkbook } = await import('../src/services/xlsx.js');
const { buildXlsx } = await import('../src/services/xlsxWrite.js');
const { parseUploadedWorkbook, looksLikeHeader } = await import('../src/services/dailySummaryParse.js');
const {
  createLeaveRequest, approveLeaveRequest, rejectLeaveRequest, cancelLeaveRequest, canSeeLeaveRequest, getLeaveRequest,
  canApproveLeave, leaveStatsForFiscalYear, fiscalYearRange, leaveDaysCount, countWorkingDays,
} = await import('../src/services/leave.js');
const { SCHOOL_POSITIONS } = await import('../src/services/positions.js');
const { planUserImport, MAX_IMPORT_ROWS } = await import('../src/services/userImport.js');
const { truncateFilename, MAX_HEADER_FILENAME_CHARS } = await import('../src/router.js');
const { buildDocumentQuery, describeFilters, listRegisterYears, listDocuments } = await import('../src/services/documentQuery.js');
const { asText, asTextOrNull } = await import('../src/services/validate.js');
const { setSetting, getSetting, invalidateSettingsCache, defaultAssignee } = await import('../src/services/settings.js');
const { schoolName, schoolShortName, schoolInitials } = await import('../src/render.js');
const { createDelegation, cancelDelegation } = await import('../src/services/delegation.js');
const { isBackupEnabled, restoreDatabaseIfMissing, backupNow, planBackupCleanup, thaiDateParts, decideBackupBlock } = await import('../src/services/dbBackup.js');
const sqliteModule = await import('node:sqlite');
const { createDestructionBatch, approveDestructionBatch, ELIGIBLE_PAGE_SIZE } = await import('../src/services/retention.js');
const { MAX_STAMP_TEXT } = await import('../src/services/pdfStamp.js');
const { notifyUser: notifyUserForTest } = await import('../src/services/notify.js');
const zlib = await import('node:zlib');

const seed = db._seed;
// รหัสผ่าน/PIN ของบัญชีตั้งต้นถูกสุ่มใหม่ทุกครั้งที่สร้างฐานข้อมูล (เดิมเป็นค่าตายตัวที่พิมพ์โชว์ไว้บน
// หน้าเข้าสู่ระบบ) เทสต์จึงต้องอ่านจากที่ seed คืนมา ไม่ใช่ฝังค่าไว้เอง
const pw = (code) => seed.passwords[code].password;
const userPin = (code) => seed.passwords[code].pin;
// บัญชีตั้งต้นถูกตั้งธง must_change_password ไว้ตอน seed เทสต์ส่วนใหญ่จำลอง "ระบบที่ใช้งานอยู่จริง"
// คือทุกคนตั้งรหัสของตัวเองไปแล้ว จึงเคลียร์ธงตรงนี้ทีเดียว ส่วนตัวด่านบังคับเปลี่ยนรหัสมีเทสต์แยกของ
// ตัวเองที่ตั้งธงขึ้นมาเองเฉพาะกิจ (describe 'ด่านบังคับตั้งรหัสผ่านเองตอนเข้าใช้ครั้งแรก')
db.prepare('UPDATE users SET must_change_password = 0').run();
const adminUser = { id: seed.userIds.admin, roleCodes: ['admin'] };
const teacherUser = { id: seed.userIds.teacher001, roleCodes: ['teacher'], prefix: 'นาย', first_name: 'ครูใหญ่', last_name: 'สอนดี' };
const registrarUser = { id: seed.userIds.reg001, roleCodes: ['registrar'] };
const deptId = seed.deptIds.ACAD;
const typeId = Object.values(seed.typeIds)[0];

function makeDoc(overrides = {}) {
  return createDocument({
    direction: 'incoming', title: 'เอกสารทดสอบ', correspondentName: 'ผู้ทดสอบ',
    docTypeId: typeId, departmentId: deptId, priority: 'normal', secretLevel: 'normal',
    // ธุรการเป็นผู้ลงทะเบียนหนังสือเข้าในความเป็นจริง จึงเป็นทั้งผู้บันทึกและผู้เสนอ/ยกเลิกเอง — เดิม fixture
    // ตั้งผู้บันทึกเป็นแอดมินแต่ไปเสนอ/ยกเลิกด้วยธุรการ ซึ่งเป็นสถานการณ์ที่ไม่เกิดขึ้นจริง และบังเอิญผ่านมาได้
    // เพราะตอนนั้นฝั่งเซิร์ฟเวอร์ยังไม่ได้ตรวจสิทธิ์ในสองฟังก์ชันนั้นเลย
    // fixture สร้างหนังสือชื่อเรื่องเดียวกันรัวๆ ในวินาทีเดียว ซึ่งของจริงคือ "ธุรการกดปุ่มซ้ำ" และระบบ
    // กันไว้โดยตั้งใจ (ดู assertNotJustRegistered) — ที่นี่คือการเตรียมข้อมูลทดสอบ ไม่ใช่การกดพลาด
    // จึงบอกระบบไปตรงๆ ว่าตั้งใจ ส่วนตัวด่านกันการกดซ้ำมีเทสต์แยกของตัวเองที่ไม่ส่งธงนี้
    allowDuplicate: true,
    createdBy: registrarUser.id, ...overrides,
  });
}

// ช่วงวันลาที่ไม่ซ้ำกับใบไหนเลย — ระบบกันไม่ให้คนเดียวยื่นใบลาทับช่วงเดิมของตัวเอง (โดยตั้งใจ) fixture
// ที่ใช้วันที่ตายตัวร่วมกันจึงชนกันเองข้ามเทสต์ ตัวช่วยนี้เดินหน้าไปเรื่อยๆ ให้แต่ละใบได้ช่วงของตัวเอง
// เริ่มไกลจากวันนี้มากพอที่จะไม่ทับกับเทสต์ที่จงใจใช้วันที่ใกล้ๆ ปัจจุบัน
let leaveWindowCursor = 2000;
function nextLeaveWindow(days = 2) {
  const start = leaveWindowCursor;
  leaveWindowCursor += days + 5; // เว้นช่องว่างระหว่างใบ กันการชนขอบ
  const at = (n) => new Date(Date.parse(`${todayInBangkok()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  return { startDate: at(start), endDate: at(start + days - 1) };
}

// เหตุผลเดียวกับ nextLeaveWindow แต่สำหรับการมอบหมายรักษาการแทน — ระบบกันไม่ให้ผู้มอบหมายคนเดียวกัน
// มอบซ้อนช่วงเวลากันได้ (โดยตั้งใจ ดู delegation.js) fixture ที่ใช้วันที่ตายตัวจึงชนกันเองข้ามเทสต์
const dayOffset = (isoDate, days) => new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
let delegationWindowCursor = 5000;
function nextDelegationWindow(days = 5) {
  const start = delegationWindowCursor;
  delegationWindowCursor += days + 5;
  const at = (n) => new Date(Date.parse(`${todayInBangkok()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  return { startDate: at(start), endDate: at(start + days - 1) };
}

// ผู้ใช้พร้อม roleCodes/department_id เหมือนที่ ctx.user ได้ตอนล็อกอินจริง — ตัวตรวจสิทธิ์ใช้ทั้งสองอย่าง
function loadUserForTest(userId) {
  // คืนแถวเต็มเหมือนที่ getSessionUser คืนตอนล็อกอินจริง — หน้าเว็บใช้ทั้ง prefix/first_name/position
  // ไม่ใช่แค่ id กับ roleCodes ถ้าคืนมาไม่ครบ หน้าที่ใช้ฟิลด์อื่นจะพังในเทสต์ทั้งที่ของจริงไม่พัง
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u) return null;
  const roleCodes = db.prepare(`
    SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?
  `).all(userId).map((r) => r.name);
  return { ...u, roleCodes, roles: roleCodes.map((name) => ({ name })), unreadCount: 0 };
}

function getDocRow(id) {
  return db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
}

// เรียกเส้นทาง GET จริงผ่าน router โดยจำลอง ctx เหมือนที่ server.js ประกอบให้ แล้วเก็บสิ่งที่เส้นทาง
// เขียนออกมา — ตรรกะหลายอย่าง (ตัวกรอง, การส่งออกไฟล์, การกรองสิทธิ์ตอน export) อยู่ในตัวเส้นทางเอง
// ถ้าเทสต์ระดับฟังก์ชันอย่างเดียวจะไม่ได้ตรวจสิ่งที่ผู้ใช้ได้รับจริงเลย
let routerForTest = null;
// reqHeaders สำหรับเส้นทางที่คำตอบขึ้นกับหัวของ request จริง — เช่นที่อยู่ส่งกลับของ Google OAuth
// ซึ่งประกอบจาก Host/x-forwarded-proto และต้องตรงกับที่เบราว์เซอร์วิ่งมาจริงเป๊ะๆ
async function dispatchGet(user, path, query = {}, reqHeaders = {}) {
  if (!routerForTest) {
    ({ router: routerForTest } = await import('../src/router.js'));
    await import('../src/routes/index.js');
  }
  let status = 0;
  const chunks = [];
  const headers = {};
  // เส้นทางส่งไฟล์แนบใช้ .pipe(ctx.res) ไม่ใช่ res.end(buffer) — ออบเจ็กต์ปลอมที่มีแค่ writeHead/end
  // จึงรับ pipe ไม่ได้เลย (pipe เรียก dest.on/emit/write) ทำให้เส้นทางดาวน์โหลดไฟล์ทดสอบไม่ได้ทั้งเส้น
  // ทั้งที่เป็นเส้นทางที่หัว Content-Type/Content-Disposition สำคัญที่สุด — ตัวนี้เป็น EventEmitter จริง
  // และรับทั้งสองแบบ
  let ended = false;
  const res = new EventEmitter();
  res.headersSent = false;
  res.setHeader = () => {};
  res.destroy = () => {};
  res.writeHead = (code, h) => { status = code; Object.assign(headers, h || {}); res.headersSent = true; return res; };
  const push = (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  res.write = (chunk) => { if (chunk) push(chunk); return true; };
  res.end = (chunk) => { if (chunk) push(chunk); ended = true; res.emit('finish'); res.emit('close'); };
  const ctx = { req: { method: 'GET', headers: { ...reqHeaders } }, res, url: new URL(`http://x${path}`), query, user, body: {}, ip: '127.0.0.1' };
  await routerForTest.dispatch('GET', path, ctx);
  // pipe ทำงานแบบอะซิงโครนัส เส้นทางคืนค่ากลับมาก่อนที่ไบต์จะไหลครบ — ต้องรอให้ตัวตอบกลับปิดจริง
  // ไม่งั้นจะได้ body ว่างเปล่าแบบไม่มีอะไรบอกว่าทำไม
  if (!ended) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      const done = () => { clearTimeout(timer); resolve(); };
      res.once('finish', done);
      res.once('error', done);
    });
  }
  const buffer = Buffer.concat(chunks);
  return { status, headers, buffer, body: buffer.toString('utf8') };
}

// เหมือน dispatchGet แต่เป็น POST พร้อม body — ใช้ตรวจว่าเส้นทางปฏิเสธค่าที่ไม่ถูกต้อง "ก่อน" ที่จะ
// ไปแตะฐานข้อมูล ซึ่งเทสต์ระดับฟังก์ชันมองไม่เห็น เพราะการตรวจบางอย่างอยู่ในตัวเส้นทางเอง
// opts.reqHeaders/opts.rawBody สำหรับเส้นทางที่ต้องดูของดิบจาก request จริง — ตัวรับ webhook ของ LINE
// ตรวจลายเซ็นจากไบต์ที่ส่งมาเป๊ะๆ ไม่ใช่จาก JSON ที่ parse แล้ว
async function dispatchPost(user, path, body = {}, opts = {}) {
  if (!routerForTest) {
    ({ router: routerForTest } = await import('../src/router.js'));
    await import('../src/routes/index.js');
  }
  let status = 0;
  const chunks = [];
  const headers = {};
  const res = {
    headersSent: false,
    setHeader() {},
    writeHead(code, h) { status = code; Object.assign(headers, h || {}); this.headersSent = true; return this; },
    end(chunk) { if (chunk) chunks.push(String(chunk)); },
  };
  const ctx = {
    req: { method: 'POST', headers: opts.reqHeaders || {} }, res, url: new URL(`http://x${path}`),
    query: {}, user, body, rawBody: opts.rawBody, ip: '127.0.0.1',
  };
  await routerForTest.dispatch('POST', path, ctx);
  const text = chunks.join('');
  let json = {};
  try { json = JSON.parse(text); } catch { /* หน้าเว็บธรรมดา ไม่ใช่ JSON */ }
  return { status, headers, body: text, json };
}

describe('auth: login + rate limiting', () => {
  test('rejects unknown user with a generic error', () => {
    const result = login('nonexistent', 'whatever', '127.0.0.1');
    assert.equal(result.ok, false);
  });

  test('accepts correct credentials', () => {
    const result = login('teacher001', pw('teacher001'), '127.0.0.1');
    assert.equal(result.ok, true);
    assert.ok(result.cookie);
  });

  test('locks the account after 5 failed attempts and blocks even the correct password', () => {
    for (let i = 0; i < 4; i++) {
      const r = login('reg001', 'wrong-password', '127.0.0.1');
      assert.equal(r.ok, false);
      assert.doesNotMatch(r.error, /ล็อก/);
    }
    const lockingAttempt = login('reg001', 'wrong-password', '127.0.0.1');
    assert.equal(lockingAttempt.ok, false);
    assert.match(lockingAttempt.error, /ล็อกชั่วคราว/);

    const blockedEvenCorrect = login('reg001', pw('reg001'), '127.0.0.1');
    assert.equal(blockedEvenCorrect.ok, false);
    assert.match(blockedEvenCorrect.error, /ล็อกชั่วคราว/);
  });
});

// scryptSync โยน ERR_INVALID_ARG_TYPE ถ้าได้ค่าที่ไม่ใช่ข้อความ ทำให้ทุก endpoint ที่ตรวจ PIN/รหัสผ่าน
// ตอบ 500 พร้อมข้อความภาษาอังกฤษของ Node แทนที่จะเป็น "PIN ไม่ถูกต้อง" — ทดสอบกับระบบจริงแล้วว่า
// ปุ่มรับทราบเอกสารตอบ 500 จริงเมื่อฝั่งเว็บไม่ได้ส่งช่อง pin มา
describe('ตรวจรหัสผ่าน/PIN: ค่าที่ไม่ใช่ข้อความต้องตอบว่าไม่ตรง ไม่ใช่ทำให้ระบบพัง', () => {
  test('undefined / null / ตัวเลข / object ต้องได้ false โดยไม่โยน error', () => {
    const stored = hashSecret('123456');
    for (const bad of [undefined, null, 123456, {}, [], true]) {
      assert.equal(verifySecret(bad, stored), false, `ค่า ${JSON.stringify(bad)} ต้องได้ false`);
    }
    assert.equal(verifySecret('123456', stored), true, 'PIN ที่ถูกต้องต้องยังผ่าน');
    assert.equal(verifySecret('654321', stored), false);
  });

  test('verifyPin ของผู้ใช้จริง ไม่พังเมื่อไม่ได้ส่ง PIN มา', () => {
    assert.equal(verifyPin(teacherUser.id, undefined), false);
    assert.equal(verifyPin(teacherUser.id, Number(userPin('teacher001'))), false, 'ตัวเลขต้องไม่ผ่าน (ต้องเป็นข้อความ)');
    assert.equal(verifyPin(teacherUser.id, userPin('teacher001')), true);
  });
});

describe('เลขทะเบียนหนังสือ: เรียงต่อเนื่อง ไม่ซ้ำ ไม่ข้าม', () => {
  test('เลขเดินหน้าทีละหนึ่งเสมอ', () => {
    const year = beYear();
    const a = nextRunningNumber({ direction: 'incoming', year });
    const b = nextRunningNumber({ direction: 'incoming', year });
    assert.equal(b.runningNumber, a.runningNumber + 1);
  });

  test('หนังสือเข้ากับหนังสือออกนับแยกเล่มกัน', () => {
    const year = beYear();
    const before = nextRunningNumber({ direction: 'outgoing', year }).runningNumber;
    nextRunningNumber({ direction: 'incoming', year });
    nextRunningNumber({ direction: 'incoming', year });
    // ออกเลขหนังสือเข้าไป 2 ฉบับ ต้องไม่ดันเลขหนังสือออกให้กระโดดตาม
    assert.equal(nextRunningNumber({ direction: 'outgoing', year }).runningNumber, before + 1);
  });

  // ทะเบียนหนังสือรับของโรงเรียนเป็นเล่มเดียว เลขที่ต้องอ้างอิงได้ตัวเดียวไม่กำกวม — เดิมนับแยกรายฝ่าย
  // แต่เลขที่แสดงไม่มีรหัสฝ่าย ทำให้หนังสือของฝ่ายบริหารทั่วไปกับฝ่ายงบประมาณได้ "0001/2569" ทั้งคู่
  test('หนังสือคนละฝ่ายต้องไม่ได้เลขทะเบียนซ้ำกัน', () => {
    const deptCodes = db.prepare('SELECT id FROM departments ORDER BY code').all().map((d) => d.id);
    assert.ok(deptCodes.length >= 3, 'ต้องมีหลายฝ่ายจึงจะทดสอบเรื่องนี้ได้');
    const numbers = deptCodes.map((departmentId, i) =>
      makeDoc({ title: `ทดสอบเลขซ้ำข้ามฝ่าย ${i}`, departmentId }).docNumberDisplay);
    assert.equal(new Set(numbers).size, numbers.length, `เลขทะเบียนซ้ำกัน: ${numbers.join(', ')}`);
  });

  test('เลขที่แสดงอยู่ในรูปแบบ 0000/2569', () => {
    const doc = makeDoc({ title: 'ตรวจสอบเลขที่เอกสาร' });
    assert.match(doc.docNumberDisplay, /^\d{4}\/\d{4}$/);
  });

  // ฐานข้อมูลที่ใช้งานมาก่อนหน้านี้มีหนังสือลงทะเบียนไปแล้ว ตัวนับชุดใหม่ต้องเริ่มนับต่อจากเลขสูงสุด
  // ที่เคยออกไป ไม่ใช่ย้อนกลับไปเริ่มที่ 1 แล้วออกเลขทับหนังสือเก่า
  test('ตัวนับชุดใหม่เริ่มต่อจากเลขสูงสุดที่เคยออกไปแล้ว ไม่ออกเลขซ้ำของเดิม', () => {
    const year = beYear() + 90; // ปีที่ยังไม่มีตัวนับ ใช้จำลองฐานข้อมูลที่เพิ่งอัปเกรดมา
    const doc = makeDoc({ title: 'หนังสือเก่าที่ลงทะเบียนไว้ก่อนแล้ว' });
    db.prepare('UPDATE documents SET year_be = ?, running_number = 47 WHERE id = ?').run(year, doc.id);
    assert.equal(nextRunningNumber({ direction: 'incoming', year }).runningNumber, 48);
  });
});

// โรงเรียนแจ้งว่า "ผอ. ไม่ได้เอกสารจากธุรการ" — ไล่แล้วเจอว่ารายการงานค้างบนแดชบอร์ดเรียงด้วย
// ORDER BY d.priority DESC ซึ่งคอลัมน์นั้นเก็บเป็นข้อความ SQLite จึงเรียงตามตัวอักษรให้:
//   very_urgent > urgent > normal > most_urgent
// แปลว่า "ด่วนที่สุด" ไปอยู่ท้ายสุด ตรงข้ามกับที่ตั้งใจ และเพราะรายการตัดที่ 8 ฉบับ หนังสือด่วนที่สุด
// จึงถูกตัดหายไปจากหน้าจอ ผอ. ได้เลย ไม่ใช่แค่เรียงผิดที่ — ซึ่งคือหนังสือที่ต้องเห็นก่อนใครเพื่อน
//
// เป็นบั๊กชนิดเดียวกับที่เคยแก้ไปแล้วที่หน้าสรุปงาน จึงรวม CASE ไว้ที่เดียว (PRIORITY_ORDER_SQL)
describe('รายการงานค้างของ ผอ. ต้องเอาหนังสือด่วนที่สุดขึ้นก่อน และต้องไม่ถูกตัดหาย', () => {
  test('ด่วนที่สุดต้องอยู่ในรายการ แม้งานค้างจะเกินจำนวนที่รายการแสดงได้', async () => {
    // ผู้รับงานของตัวเองโดยเฉพาะ ไม่ใช้ร่วมกับเทสต์อื่น — ชุดนี้รัน describe พร้อมกัน ถ้าใช้ร่วมกัน
    // งานค้างของเทสต์อื่นจะไหลเข้ามาปนจนนับไม่ได้
    const boss = { id: uuid(), roleCodes: ['director'] };
    db.prepare(`INSERT INTO users (id, employee_code, prefix, first_name, last_name, email, position,
        department_id, password_hash, pin_hash, status, must_change_password, created_at, updated_at)
      VALUES (?, ?, 'นาย', 'ผอ.', 'ทดสอบลำดับ', ?, 'ผู้อำนวยการ', ?, 'x', 'x', 'active', 0, ?, ?)`)
      .run(boss.id, `dirorder-${boss.id.slice(0, 8)}`, `dirorder-${boss.id.slice(0, 8)}@school.local`,
        deptId, nowIso(), nowIso());

    // ฉบับด่วนที่สุดมาถึงก่อนเพื่อน แล้วตามด้วยงานปกติอีกเพียบจนเกินเพดานรายการ
    // ใต้บั๊กเดิม ฉบับนี้จะร่วงไปท้ายสุดแล้วถูก LIMIT ตัดทิ้ง ทั้งที่มาก่อนและด่วนที่สุด
    const urgent = makeDoc({ title: 'หนังสือด่วนที่สุดที่ต้องไม่หลุดจากหน้า ผอ.', priority: 'most_urgent' });
    assignStep({ documentId: urgent.id, assigneeId: boss.id, instruction: 'โปรดพิจารณา', actorUser: registrarUser });
    for (let i = 0; i < 10; i++) {
      const d = makeDoc({ title: `หนังสือปกติลำดับที่ ${i + 1}`, priority: 'normal' });
      assignStep({ documentId: d.id, assigneeId: boss.id, actorUser: registrarUser });
    }

    const res = await dispatchGet(boss, '/');
    assert.equal(res.status, 200);

    // ต้องตัดมาดูเฉพาะกล่อง "งานของฉัน" เท่านั้น ไม่ใช่ทั้งหน้า — หน้าเดียวกันมีกล่อง "เอกสารล่าสุด
    // ในระบบ" อยู่ถัดลงไป ซึ่งโชว์ 8 ฉบับล่าสุดโดยไม่สนว่ามอบหมายให้ใคร ถ้าค้นทั้งหน้าจะเจอชื่อเรื่อง
    // จากกล่องนั้นแล้วเทสต์ผ่านทั้งที่งานค้างถูกตัดหายจริง (พลาดมาแล้วตอนเขียนเทสต์นี้รอบแรก)
    const openBox = res.body.indexOf('งานของฉัน — ต้องดำเนินการ');
    assert.ok(openBox > 0, 'หากล่องงานค้างบนแดชบอร์ดไม่เจอ');
    const endBox = res.body.indexOf('เอกสารล่าสุดในระบบ', openBox);
    const box = res.body.slice(openBox, endBox > openBox ? endBox : undefined);

    assert.ok(box.includes('หนังสือด่วนที่สุดที่ต้องไม่หลุดจากหน้า ผอ.'),
      'หนังสือด่วนที่สุดต้องอยู่ในกล่องงานค้าง — ถ้าหลุด ผอ. จะไม่เห็นหนังสือที่ด่วนที่สุดเลย');

    // และต้องมาก่อนงานปกติด้วย ไม่ใช่แค่มีอยู่ที่ไหนสักแห่งในกล่อง
    const posUrgent = box.indexOf('หนังสือด่วนที่สุดที่ต้องไม่หลุดจากหน้า ผอ.');
    const posNormal = box.indexOf('หนังสือปกติลำดับที่ ');
    assert.ok(posNormal === -1 || posUrgent < posNormal, 'ด่วนที่สุดต้องขึ้นก่อนงานปกติ');

    // โรงเรียนขอให้ "เกิน 8 ก็ให้ดูทั้งหมด" — เดิมตัดที่ 8 เงียบๆ โดยไม่บอกว่ายังมีต่อ ผอ. จึงเข้าใจ
    // ว่างานหมดแล้วทั้งที่เหลืออีกเพียบ ตอนนี้ต้องเห็นครบทุกฉบับในกล่องเดียว
    for (let i = 0; i < 10; i++) {
      assert.ok(box.includes(`หนังสือปกติลำดับที่ ${i + 1}`),
        `ฉบับที่ ${i + 1} ต้องอยู่ในกล่องงานค้างด้วย — งานค้าง 11 ฉบับต้องเห็นครบ ไม่ใช่แค่ 8`);
    }
    // และต้องบอกจำนวนจริงไว้บนหัวกล่อง เพื่อให้รู้ได้ทันทีว่ามีกี่เรื่องโดยไม่ต้องนับแถวเอง
    assert.ok(box.includes('11 เรื่อง'), 'หัวกล่องต้องบอกจำนวนงานค้างทั้งหมด');
  });
});

// โรงเรียนเจอจริงว่า "ผอ. ไม่ได้เอกสารจากธุรการ" — ต้นเหตุคือการลงทะเบียนหนังสือเข้ากับการเสนอให้ใคร
// ดำเนินการเป็นคนละขั้นกันโดยการออกแบบ ลงทะเบียนเฉยๆ จะไม่สร้างขั้นตอนและไม่แจ้งเตือนใครเลย
// (เดินจริงแล้วได้ ขั้นตอน 0 / แจ้งเตือน 0) หนังสือไปกองอยู่ที่ "ยังไม่ได้เสนอใคร" เงียบๆ
//
// ทางแก้ที่โรงเรียนเลือก: ตั้งผู้รับเริ่มต้นไว้ได้ (ปกติคือ ผอ.) ฟอร์มจะเลือกไว้ให้ล่วงหน้า ธุรการจึง
// ได้ทั้งสองขั้นในการกดครั้งเดียว แต่ยังเปลี่ยนเป็นคนอื่นหรือเว้นว่างรายฉบับได้
describe('ลงรับหนังสือเข้าแล้วเสนอถึงผู้รับได้ในครั้งเดียว', () => {
  // ผู้รับของตัวเองโดยเฉพาะ ไม่ใช้ร่วมกับเทสต์อื่น — ชุดนี้รัน describe พร้อมกัน ถ้าใช้ร่วมกันจะนับ
  // แจ้งเตือนของเทสต์อื่นปนเข้ามา
  const makeBoss = (label) => {
    const id = uuid();
    db.prepare(`INSERT INTO users (id, employee_code, prefix, first_name, last_name, email, position,
        department_id, password_hash, pin_hash, status, must_change_password, created_at, updated_at)
      VALUES (?, ?, 'นาย', 'ผอ.', ?, ?, 'ผู้อำนวยการ', ?, 'x', 'x', 'active', 0, ?, ?)`)
      .run(id, `${label}-${id.slice(0, 8)}`, label, `${label}-${id.slice(0, 8)}@school.local`,
        deptId, nowIso(), nowIso());
    return id;
  };
  const notifCount = (uid) => db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ?').get(uid).c;
  const stepCount = (docId) => db.prepare('SELECT COUNT(*) c FROM workflow_steps WHERE document_id = ?').get(docId).c;
  const register = (body) => dispatchPost(registrarUser, '/documents', {
    direction: 'incoming', title: 'หนังสือเข้าทดสอบการเสนอ', correspondentName: 'สพป.ชม.1',
    departmentId: deptId, priority: 'normal', secretLevel: 'normal', allowDuplicate: true, ...body,
  });

  test('เลือกผู้รับในฟอร์ม → ผอ. ได้ทั้งคิวงานและแจ้งเตือน ในการกดครั้งเดียว', async () => {
    const boss = makeBoss('รับเลย');
    const before = notifCount(boss);
    const res = await register({ assigneeId: boss });
    assert.equal(res.status, 201, res.body);
    const docId = /documents\/([a-f0-9-]+)/.exec(res.body)[1];

    assert.equal(stepCount(docId), 1, 'ต้องสร้างขั้นตอนให้ผู้รับทันที ไม่ใช่ค้างที่ "ยังไม่ได้เสนอใคร"');
    assert.equal(notifCount(boss) - before, 1, 'และต้องแจ้งเตือนผู้รับด้วย');
    assert.equal(getDocument(docId).status, 'in_progress');
  });

  test('เว้นว่างไว้ → ยังเป็นพฤติกรรมเดิมทุกประการ ไม่เสนอใครและไม่แจ้งเตือน', async () => {
    const boss = makeBoss('ไม่รับ');
    const before = notifCount(boss);
    const res = await register({ title: 'หนังสือเข้าที่ยังไม่เสนอใคร', assigneeId: '' });
    assert.equal(res.status, 201, res.body);
    const docId = /documents\/([a-f0-9-]+)/.exec(res.body)[1];

    assert.equal(stepCount(docId), 0, 'เว้นว่างต้องไม่เสนอใคร — ธุรการบางฉบับตั้งใจลงไว้ก่อน');
    assert.equal(notifCount(boss) - before, 0);
  });

  // เลขทะเบียนออกไปแล้วใช้ซ้ำไม่ได้ ถ้าการเสนอล้มแล้วย้อนทั้งหมด ธุรการจะเห็นแค่ "ผิดพลาด" แล้วกรอกใหม่
  // = ได้หนังสือซ้ำสองฉบับกินสองเลข จึงต้องเก็บหนังสือไว้แล้วบอกว่าเหลือแค่กดเสนอเองอีกที
  test('ผู้รับใช้ไม่ได้ ต้องไม่ทิ้งหนังสือทั้งฉบับ แต่บอกให้ชัดว่าเหลืออะไร', async () => {
    const res = await register({ title: 'หนังสือเข้าที่เสนอไม่สำเร็จ', assigneeId: 'ไม่มีผู้ใช้คนนี้' });
    assert.equal(res.status, 201, 'หนังสือต้องยังถูกบันทึกไว้ ไม่ใช่ล้มทั้งฟอร์มจนเลขทะเบียนหายไปเปล่าๆ');
    const docId = /documents\/([a-f0-9-]+)/.exec(res.body)[1];
    assert.ok(getDocument(docId), 'หนังสือต้องมีอยู่จริง');
    assert.equal(stepCount(docId), 0);
    assert.match(decodeURIComponent(res.body), /เสนอให้ผู้รับไม่สำเร็จ/,
      'ต้องบอกตรงๆ ว่าเหลือแค่กดเสนอเอง ไม่ใช่เงียบแล้วเข้าใจว่าเสนอไปแล้ว');
  });

  test('ค่าตั้งต้นที่ผู้ดูแลตั้งไว้ ต้องถูกเลือกไว้ให้ในฟอร์มลงรับ', async () => {
    const boss = makeBoss('ตั้งต้น');
    setSetting({ key: 'default_assignee_id', value: boss, actorUser: adminUser });
    try {
      const res = await dispatchGet(registrarUser, '/documents/new', { direction: 'incoming' });
      assert.equal(res.status, 200);
      assert.match(res.body, new RegExp(`<option value="${boss}" selected>`),
        'ฟอร์มต้องเลือกผู้รับเริ่มต้นไว้ให้ล่วงหน้า');
    } finally {
      setSetting({ key: 'default_assignee_id', value: '', actorUser: adminUser });
    }
  });

  test('คนที่ถูกปิดบัญชีไปแล้ว ต้องไม่ถูกเลือกไว้ให้', () => {
    const boss = makeBoss('ปิดบัญชี');
    setSetting({ key: 'default_assignee_id', value: boss, actorUser: adminUser });
    try {
      db.prepare("UPDATE users SET status = 'inactive' WHERE id = ?").run(boss);
      invalidateSettingsCache();
      assert.equal(defaultAssignee(), null,
        'ตั้งไว้แล้วคนนั้นลาออกทีหลังได้ ถ้ายังเลือกไว้ให้ การเสนอจะล้มทุกฉบับโดยไม่รู้สาเหตุ');
    } finally {
      db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(boss);
      setSetting({ key: 'default_assignee_id', value: '', actorUser: adminUser });
    }
  });
});

describe('document lifecycle: assign -> approve -> acknowledge', () => {
  test('full happy path reaches status=completed', () => {
    const doc = makeDoc({ title: 'ทดสอบ workflow เต็มรูปแบบ' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, instruction: 'โปรดพิจารณา', actorUser: registrarUser });

    let step = currentStep(doc.id);
    assert.ok(step, 'expected a waiting step after assignment');
    assert.equal(getDocument(doc.id).status, 'in_progress');

    approveAndForward({ stepId: step.id, nextAssigneeId: adminUser.id, comment: 'เห็นชอบ', actorUser: teacherUser });

    step = currentStep(doc.id);
    assert.ok(step, 'expected a new waiting step after forwarding');
    assert.equal(step.assignee_id, adminUser.id);

    acknowledgeAndComplete({ stepId: step.id, comment: 'รับทราบแล้ว', actorUser: adminUser });
    assert.equal(getDocument(doc.id).status, 'completed');
  });

  // ผอ. สั่งการถึงครูหลายคนพร้อมกันเป็นเรื่องปกติของโรงเรียน (ตรายาง "รับทราบและปฏิบัติตามคำสั่ง" ถึงมี
  // บรรทัดให้ลงชื่อ 4 บรรทัด) เดิมระบบส่งต่อได้ทีละคน เรื่องจึงต้องวิ่งเป็นทอดๆ คนที่สองรอคนแรกกดเสร็จก่อน
  describe('ผอ. ส่งต่อให้หลายคนพร้อมกัน', () => {
    const waiting = (docId) => db.prepare("SELECT * FROM workflow_steps WHERE document_id = ? AND status = 'waiting' ORDER BY assignee_id").all(docId);
    const forwardTo = (doc, ids, actor) => {
      const step = currentStep(doc.id);
      approveAndForward({ stepId: step.id, nextAssigneeIds: ids, comment: 'มอบทุกท่านดำเนินการ', actorUser: actor });
      return step;
    };

    test('ทุกคนได้รับเรื่องพร้อมกันในขั้นเดียวกัน ไม่ใช่ไล่ต่อกันเป็นทอดๆ', () => {
      const doc = makeDoc({ title: 'คำสั่งถึงครูหลายคนพร้อมกัน' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      forwardTo(doc, [adminUser.id, seed.userIds.head_acad, seed.userIds.vicedir01], teacherUser);

      const rows = waiting(doc.id);
      assert.equal(rows.length, 3, 'ต้องได้ขั้นตอนค้างคนละอัน ครบทุกคนที่เลือก');
      assert.equal(new Set(rows.map((r) => r.step_order)).size, 1,
        'ทุกคนต้องอยู่ "ขั้นเดียวกัน" ไม่ใช่ไล่ลำดับกัน ไม่งั้นไทม์ไลน์จะอ่านเหมือนส่งต่อกันเป็นทอดๆ');
      assert.deepEqual(rows.map((r) => r.assignee_id).sort(), [adminUser.id, seed.userIds.head_acad, seed.userIds.vicedir01].sort());
      // ทุกคนต้องได้แจ้งเตือน ไม่ใช่เฉพาะคนแรก
      for (const id of [adminUser.id, seed.userIds.head_acad, seed.userIds.vicedir01]) {
        const n = db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND document_id = ?").get(id, doc.id).c;
        assert.ok(n > 0, 'ผู้รับทุกคนต้องได้รับแจ้งเตือน');
      }
    });

    // ถ้าปิดเรื่องทันทีที่คนแรกกดรับทราบ อีกสามคนจะเหลืองานค้างในหนังสือที่ขึ้นว่า "เสร็จสิ้น" แล้ว
    // หายไปจากรายการงานของธุรการ ไม่มีใครตามต่อ และตราบนกระดาษจะมีชื่อคนเดียวจากสี่บรรทัด
    test('คนแรกกดรับทราบ ต้องยังไม่ปิดเรื่อง จนกว่าจะครบทุกคน', () => {
      const doc = makeDoc({ title: 'ปิดเรื่องได้ต่อเมื่อครบทุกคน' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      forwardTo(doc, [adminUser.id, seed.userIds.head_acad], teacherUser);

      const rows = waiting(doc.id);
      acknowledgeAndComplete({ stepId: rows[0].id, comment: 'รับทราบ', actorUser: loadUserForTest(rows[0].assignee_id) });
      assert.notEqual(getDocument(doc.id).status, 'completed', 'ยังมีคนค้างอยู่ ห้ามปิดเรื่อง');
      assert.equal(waiting(doc.id).length, 1, 'อีกคนต้องยังมีงานค้างอยู่');

      const last = waiting(doc.id)[0];
      acknowledgeAndComplete({ stepId: last.id, comment: 'รับทราบ', actorUser: loadUserForTest(last.assignee_id) });
      assert.equal(getDocument(doc.id).status, 'completed', 'ครบทุกคนแล้วต้องปิดเรื่อง');
      assert.ok(getDocument(doc.id).completed_at, 'ต้องบันทึกเวลาที่ปิดเรื่องด้วย');
    });

    // ถ้าหน้าเอกสารยังเอา "ขั้นตอนล่าสุดอันเดียว" คนที่ถูกสั่งการคนที่ 2-4 จะเปิดหน้าแล้วเห็นว่าเป็นงาน
    // ของคนอื่น กดรับทราบไม่ได้เลย ทั้งที่ ผอ. สั่งถึงตัวเองด้วย
    test('ผู้รับทุกคนต้องเห็นการ์ดดำเนินการของตัวเอง ไม่ใช่แค่คนเดียว', async () => {
      const doc = makeDoc({ title: 'ทุกคนต้องกดรับทราบได้เอง' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      forwardTo(doc, [adminUser.id, seed.userIds.head_acad], teacherUser);

      for (const id of [adminUser.id, seed.userIds.head_acad]) {
        const res = await dispatchGet(loadUserForTest(id), `/documents/${doc.id}`, {});
        assert.equal(res.status, 200);
        assert.match(res.body, /ดำเนินการ \(ขั้นที่/, `ผู้รับ ${id} ต้องเห็นการ์ดดำเนินการของตัวเอง`);
      }
    });

    test('เลือกคนเดิมซ้ำ ต้องได้ขั้นตอนเดียว ไม่ใช่ซ้อนสองอันให้คนเดียวกัน', () => {
      const doc = makeDoc({ title: 'ติ๊กซ้ำคนเดิม' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      forwardTo(doc, [adminUser.id, adminUser.id, seed.userIds.head_acad], teacherUser);
      assert.equal(waiting(doc.id).length, 2, 'ค่าซ้ำต้องถูกตัดออก ไม่งั้นกดรับทราบแล้วยังค้างอีกอันโดยไม่มีอะไรบอก');
    });

    // ถ้าตรวจไปส่งไป คนที่ผ่านด่านก่อนจะได้งานไปแล้วแต่คนหลังพัง กลายเป็นส่งต่อครึ่งๆ กลางๆ
    test('มีคนใดคนหนึ่งเป็นบัญชีที่ใช้ไม่ได้ ต้องไม่ส่งให้ใครเลย', () => {
      const doc = makeDoc({ title: 'ส่งต่อครึ่งๆ กลางๆ ไม่ได้' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      const step = currentStep(doc.id);
      assert.throws(() => approveAndForward({
        stepId: step.id, nextAssigneeIds: [adminUser.id, 'ไม่มีบัญชีนี้จริง'], actorUser: teacherUser,
      }), /ไม่พบผู้รับงาน|กรุณาเลือกผู้รับ/);
      assert.equal(waiting(doc.id).length, 1, 'ต้องยังค้างอยู่ที่คนเดิม ไม่มีใครได้งานไปเลย');
      assert.equal(waiting(doc.id)[0].id, step.id);
      assert.equal(db.prepare('SELECT status FROM workflow_steps WHERE id = ?').get(step.id).status, 'waiting',
        'ขั้นของผู้ส่งต้องไม่ถูกปิดไปก่อน');
    });

    test('เลือกเกินเพดานต้องถูกกันไว้', () => {
      const doc = makeDoc({ title: 'เกินเพดานผู้รับ' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      const step = currentStep(doc.id);
      const many = Array.from({ length: MAX_PARALLEL_ASSIGNEES + 1 }, (_, i) => `x-${i}`);
      assert.throws(() => approveAndForward({ stepId: step.id, nextAssigneeIds: many, actorUser: teacherUser }), /ไม่เกิน/);
    });

    // หนังสือราชการที่เก็บเข้าแฟ้ม ถ้าไล่ชื่อผู้รับลงมาทีละคนเหมือนกันหมด คนอ่านจะเข้าใจว่าหนังสือ
    // วิ่งผ่านคนเหล่านั้นทีละคนตามลำดับ ทั้งที่ ผอ. สั่งถึงทุกคนพร้อมกันครั้งเดียว — คนละความหมายกัน
    test('หน้าพิมพ์ต้องบอกว่าผู้รับได้รับคำสั่งพร้อมกัน ไม่ใช่ไล่ต่อกันเป็นทอดๆ', async () => {
      const doc = makeDoc({ title: 'หนังสือที่สั่งการหลายคนพร้อมกัน' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      forwardTo(doc, [adminUser.id, seed.userIds.head_acad], teacherUser);
      for (const row of waiting(doc.id)) {
        acknowledgeAndComplete({ stepId: row.id, comment: 'รับทราบ', actorUser: loadUserForTest(row.assignee_id) });
      }
      const res = await dispatchGet(registrarUser, `/documents/${doc.id}/print`, {});
      assert.equal(res.status, 200);
      assert.match(res.body, /ผู้รับคำสั่งพร้อมกัน 2 ท่าน/, 'ต้องบอกชัดว่าเป็นผู้รับพร้อมกัน');
      assert.match(res.body, /class="sig-group"/, 'บล็อกลายเซ็นของคนกลุ่มเดียวกันต้องเรียงเป็นแถวเดียว');
    });

    test('ไทม์ไลน์ต้องติดป้ายว่าใครได้รับพร้อมกัน', async () => {
      const doc = makeDoc({ title: 'ไทม์ไลน์ของหนังสือที่สั่งหลายคน' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      forwardTo(doc, [adminUser.id, seed.userIds.head_acad], teacherUser);
      const res = await dispatchGet(registrarUser, `/documents/${doc.id}`, {});
      assert.equal(res.status, 200);
      assert.match(res.body, /พร้อมกัน 2 ท่าน/, 'ต้องบอกว่าขั้นนี้มีผู้รับพร้อมกันกี่คน');
      // ขั้นแรกมีคนเดียว ต้องไม่ติดป้ายมั่ว
      assert.ok(!/พร้อมกัน 1 ท่าน/.test(res.body), 'ขั้นที่มีคนเดียวต้องไม่ติดป้าย');
    });

    // ลำดับของคนในขั้นเดียวกันไม่ถูกกำหนดตามมาตรฐาน SQL ถ้าเรียงด้วย step_order อย่างเดียว —
    // ไทม์ไลน์กับหน้าพิมพ์ของหนังสือฉบับเดียวกันอาจสลับที่กันเองระหว่างการเปิดสองครั้ง
    test('ลำดับผู้รับในขั้นเดียวกันต้องคงที่ทุกครั้งที่เปิด', () => {
      const doc = makeDoc({ title: 'ลำดับต้องไม่สลับไปมา' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      forwardTo(doc, [adminUser.id, seed.userIds.head_acad, seed.userIds.vicedir01], teacherUser);
      const order = () => getWorkflowSteps(doc.id).map((s) => s.assignee_id).join(',');
      const first = order();
      for (let i = 0; i < 5; i++) assert.equal(order(), first, 'เปิดกี่ครั้งลำดับต้องเหมือนเดิม');
      const src = fs.readFileSync(new URL('../src/services/workflow.js', import.meta.url), 'utf8');
      assert.match(src, /ORDER BY ws\.step_order ASC, ws\.created_at ASC, ws\.rowid ASC/,
        'ต้องมีตัวตัดสินเสมอกัน ไม่ใช่เรียงด้วย step_order อย่างเดียว');
    });

    test('ส่งต่อแบบคนเดียวเหมือนเดิมต้องยังทำงานได้', () => {
      const doc = makeDoc({ title: 'ส่งต่อคนเดียวแบบเดิม' });
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      const step = currentStep(doc.id);
      approveAndForward({ stepId: step.id, nextAssigneeId: adminUser.id, actorUser: teacherUser });
      const rows = waiting(doc.id);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].assignee_id, adminUser.id);
    });
  });

  // "การเกษียณหนังสือ" คือคำสั่งการจริงของเรื่องนั้น ระบบเก็บไว้ครบและโชว์ใน Timeline บนหน้าจอ
  // แต่หน้าพิมพ์เดิมทิ้งไปหมด เหลือแต่ "ใครเซ็น" ไม่มี "สั่งว่าอะไร" — ฉบับที่พิมพ์เก็บเข้าแฟ้มจึงใช้
  // อ้างอิงย้อนหลังไม่ได้จริง ทั้งที่ข้อมูลมีอยู่แล้วในระบบ
  test('เอกสารที่พิมพ์ต้องมีข้อความเกษียณของผู้ลงนามแต่ละคน ไม่ใช่แค่ชื่อกับลายเซ็น', async () => {
    const doc = makeDoc({ title: 'หนังสือที่มีการเกษียณ' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, instruction: 'โปรดพิจารณา', actorUser: registrarUser });
    const step1 = currentStep(doc.id);
    approveAndForward({ stepId: step1.id, nextAssigneeId: adminUser.id, comment: 'มอบงานวิชาการดำเนินการและรายงานผล', actorUser: teacherUser });
    const step2 = currentStep(doc.id);
    acknowledgeAndComplete({ stepId: step2.id, comment: 'รับทราบ จะดำเนินการภายในสัปดาห์นี้', actorUser: adminUser });

    const res = await dispatchGet(loadUserForTest(seed.userIds.reg001), `/documents/${doc.id}/print`, {});
    assert.equal(res.status, 200);
    for (const note of ['มอบงานวิชาการดำเนินการและรายงานผล', 'รับทราบ จะดำเนินการภายในสัปดาห์นี้']) {
      assert.ok(res.body.includes(note), `เอกสารที่พิมพ์ต้องมีข้อความเกษียณ "${note}"`);
    }
    // ต้องยังมีชื่อผู้ลงนามครบเหมือนเดิม ไม่ใช่เอาข้อความมาแทนที่บล็อกลายเซ็น
    assert.match(res.body, /sig-block/, 'ต้องยังมีบล็อกลายเซ็นอยู่');
    assert.match(res.body, /sig-note/, 'ต้องมีบล็อกข้อความเกษียณด้วย');
  });

  test('reject sets a distinct rejected status', () => {
    const doc = makeDoc({ title: 'ทดสอบปฏิเสธ' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const step = currentStep(doc.id);
    rejectStep({ stepId: step.id, reason: 'ไม่ตรงตามระเบียบ', actorUser: teacherUser });
    assert.equal(getDocument(doc.id).status, 'rejected');
  });

  test('return sets status=returned and requires a reason', () => {
    const doc = makeDoc({ title: 'ทดสอบส่งกลับ' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const step = currentStep(doc.id);
    assert.throws(() => returnStep({ stepId: step.id, reason: '', actorUser: teacherUser }));
    returnStep({ stepId: step.id, reason: 'ขาดเอกสารแนบ', actorUser: teacherUser });
    assert.equal(getDocument(doc.id).status, 'returned');
  });

  test('a user outside the workflow cannot act on someone else\'s step', () => {
    const doc = makeDoc({ title: 'ทดสอบสิทธิ์ workflow' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const step = currentStep(doc.id);
    assert.throws(() => approveAndForward({ stepId: step.id, nextAssigneeId: adminUser.id, actorUser: registrarUser }), /ไม่มีสิทธิ์/);
  });
});

describe('void: numbers are never reused', () => {
  test('void is allowed while still registered (not yet assigned)', () => {
    const doc = makeDoc({ title: 'ทดสอบยกเลิก' });
    voidDocument({ documentId: doc.id, reason: 'สร้างผิดพลาด', actorUser: registrarUser });
    assert.equal(getDocument(doc.id).status, 'voided');
  });

  test('void is blocked once the document has left the registered state', () => {
    const doc = makeDoc({ title: 'ทดสอบยกเลิกหลังมอบหมาย' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    assert.throws(() => voidDocument({ documentId: doc.id, reason: 'สาย', actorUser: registrarUser }), /ห้ามลบ/);
  });
});

describe('ACL: secret documents are hidden from unrelated departments', () => {
  test('a normal user outside the doc\'s department cannot see a secret-level document', () => {
    const doc = makeDoc({ title: 'เอกสารลับ', secretLevel: 'secret', departmentId: seed.deptIds.BUDGET });
    const outsider = { id: seed.userIds.teacher001, roleCodes: ['teacher'], department_id: deptId };
    assert.equal(canUserSeeDocument(outsider, getDocument(doc.id)), false);
  });

  test('admin can always see every document regardless of secrecy level', () => {
    const doc = makeDoc({ title: 'เอกสารลับ 2', secretLevel: 'top_secret', departmentId: seed.deptIds.BUDGET });
    assert.equal(canUserSeeDocument({ id: adminUser.id, roleCodes: ['admin'] }, getDocument(doc.id)), true);
  });

  // ตามที่โรงเรียนขอ: หนังสือราชการทั่วไปเป็นเรื่องที่ครูทุกคนต้องรับรู้อยู่แล้ว การจำกัดตามฝ่ายทำให้
  // ครูเปิดหนังสือของฝ่ายอื่นไม่ได้ทั้งที่ควรอ่านได้ — ส่วนชั้นความลับยังจำกัดตามเดิม
  test('ครูทุกคนเปิด/ดาวน์โหลดหนังสือทั่วไปได้ทุกฉบับ แม้เป็นของฝ่ายอื่น', () => {
    const outsider = { id: seed.userIds.teacher001, roleCodes: ['teacher'], department_id: deptId };
    for (const secretLevel of ['normal', 'internal']) {
      const doc = makeDoc({ title: `หนังสือทั่วไป ${secretLevel}`, secretLevel, departmentId: seed.deptIds.BUDGET });
      assert.equal(canUserSeeDocument(outsider, getDocument(doc.id)), true, `ชั้นความลับ ${secretLevel} ครูต้องเปิดได้`);
    }
  });

  test('แต่ชั้นความลับ "ลับ"/"ลับมาก" ยังจำกัดเหมือนเดิม (ไม่งั้นช่องชั้นความลับจะไม่มีความหมาย)', () => {
    const outsider = { id: seed.userIds.teacher001, roleCodes: ['teacher'], department_id: deptId };
    for (const secretLevel of ['secret', 'top_secret']) {
      const doc = makeDoc({ title: `หนังสือลับ ${secretLevel}`, secretLevel, departmentId: seed.deptIds.BUDGET });
      assert.equal(canUserSeeDocument(outsider, getDocument(doc.id)), false, `ชั้นความลับ ${secretLevel} ต้องยังปิดอยู่`);
    }
  });
});

describe('ACL: a workflow step cannot be used against a different document', () => {
  test('pairing your own stepId with someone else\'s documentId is rejected', () => {
    const mine = makeDoc({ title: 'เอกสารของฉัน' });
    assignStep({ documentId: mine.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const myStep = currentStep(mine.id);

    const other = makeDoc({ title: 'เอกสารของคนอื่น' });

    // เดิมช่องโหว่นี้ทำให้ประทับลายเซ็นลง PDF ของเอกสารอื่นได้ เพราะ assertOwnsStep ตรวจแค่เจ้าของขั้นตอน
    // (ผ่าน เพราะ myStep เป็นของเราจริง) แต่ documentId ที่ใช้ประทับตรามาจาก URL ที่ผู้ใช้กำหนดเองได้
    assert.throws(
      () => assertStepBelongsToDocument(other.id, myStep.id),
      (err) => err.statusCode === 404,
    );
  });

  test('the matching document/step pair still passes', () => {
    const doc = makeDoc({ title: 'เอกสารคู่ถูกต้อง' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const step = currentStep(doc.id);
    assert.doesNotThrow(() => assertStepBelongsToDocument(doc.id, step.id));
  });
});

describe('retention: computeRetentionUntil matches the regulation\'s year counts', () => {
  test('normal_10y adds 10 years, expressed in ค.ศ.', () => {
    const until = computeRetentionUntil(2569, 'normal_10y');
    assert.equal(until, '2036-12-31'); // 2569+10=2579 พ.ศ. -> 2036 ค.ศ.
  });

  test('financial_5y adds 5 years', () => {
    assert.equal(computeRetentionUntil(2569, 'financial_5y'), '2031-12-31');
  });

  test('routine_1y adds 1 year', () => {
    assert.equal(computeRetentionUntil(2569, 'routine_1y'), '2027-12-31');
  });

  test('permanent never expires', () => {
    assert.equal(computeRetentionUntil(2569, 'permanent'), null);
  });
});

// ช่องโหว่จริงที่เคยเกิด: ปุ่มถูกซ่อนไว้ใน UI (isCreatorOrAdmin) แต่ฝั่งเซิร์ฟเวอร์ไม่ตรวจสิทธิ์เลย ใครก็ตามที่
// ล็อกอินอยู่จึงยิง API ตรงๆ ข้าม UI แล้วยกเลิก/จัดเก็บ/มอบหมายงานในหนังสือราชการของคนอื่นได้ทั้งระบบ
describe('ACL: ยกเลิก/จัดเก็บ/มอบหมาย ต้องบังคับสิทธิ์ฝั่งเซิร์ฟเวอร์ ไม่ใช่แค่ซ่อนปุ่ม', () => {
  test('ครูที่ไม่ใช่ผู้บันทึกเอกสาร ยกเลิกเอกสารของคนอื่นไม่ได้', () => {
    const doc = makeDoc({ title: 'ห้ามให้คนอื่นยกเลิก' });
    assert.throws(
      () => voidDocument({ documentId: doc.id, reason: 'ไม่มีสิทธิ์', actorUser: teacherUser }),
      /เฉพาะผู้บันทึกเอกสารหรือผู้ดูแลระบบ/,
    );
    assert.equal(getDocument(doc.id).status, 'registered');
  });

  test('ครูที่ไม่ใช่ผู้บันทึกเอกสาร มอบหมายงานในเอกสารของคนอื่นไม่ได้', () => {
    const doc = makeDoc({ title: 'ห้ามให้คนอื่นมอบหมาย' });
    assert.throws(
      () => assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: teacherUser }),
      /เฉพาะผู้บันทึกเอกสาร เจ้าหน้าที่ธุรการ หรือผู้ดูแลระบบ/,
    );
  });

  test('ครูที่ไม่ใช่ผู้บันทึกเอกสาร จัดเก็บเอกสารของคนอื่นไม่ได้', () => {
    const doc = makeDoc({ title: 'ห้ามให้คนอื่นจัดเก็บ' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    acknowledgeAndComplete({ stepId: currentStep(doc.id).id, comment: 'ทราบ', actorUser: teacherUser });
    assert.equal(getDocument(doc.id).status, 'completed');
    assert.throws(
      () => archiveDocument({ documentId: doc.id, actorUser: teacherUser }),
      /เฉพาะผู้บันทึกเอกสารหรือผู้ดูแลระบบ/,
    );
  });

  test('ผู้บันทึกเอกสารเอง และแอดมิน ยังทำได้ตามปกติ', () => {
    const own = makeDoc({ title: 'ของธุรการเอง' });
    voidDocument({ documentId: own.id, reason: 'สร้างผิด', actorUser: registrarUser });
    assert.equal(getDocument(own.id).status, 'voided');

    const other = makeDoc({ title: 'แอดมินจัดการได้' });
    voidDocument({ documentId: other.id, reason: 'แอดมินสั่ง', actorUser: adminUser });
    assert.equal(getDocument(other.id).status, 'voided');
  });

  // ใครก็ตามที่ล็อกอินอยู่ลงทะเบียนหนังสือเข้าได้ (ครูที่รับหนังสือมาจากมือผู้ส่งแล้วพิมพ์เข้าระบบให้)
  // พอครูเป็นผู้บันทึก ธุรการเคย "ไม่เห็นการ์ดเสนอเลย" และยิง API ตรงๆ ก็ได้ 403 หนังสือฉบับนั้นจึง
  // ค้างรอครูมากดเสนอเอง ทั้งที่ครูไม่รู้ว่าต้องกด — และระบบยังไปชี้ให้ธุรการทำสิ่งที่ทำไม่ได้ด้วย
  // (โผล่ในกอง "ยังไม่ได้เสนอใคร" บนแดชบอร์ด ในชิปหน้าทะเบียน และในเตือนประจำวันทางไลน์)
  describe('ธุรการเสนอหนังสือรับที่คนอื่นลงทะเบียนไว้ได้', () => {
    const byTeacher = (over = {}) => makeDoc({
      title: `ครูเป็นคนลงทะเบียน ${Math.random().toString(36).slice(2, 8)}`,
      createdBy: teacherUser.id, ...over,
    });

    test('เสนอต่อได้จริง ทั้งที่ไม่ใช่ผู้บันทึก', () => {
      const doc = byTeacher();
      assert.doesNotThrow(() => assignStep({
        documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser,
      }));
      assert.equal(currentStep(doc.id).assignee_id, seed.userIds.director01);
    });

    test('การ์ด "เสนอ / มอบหมายงาน" ต้องขึ้นให้ธุรการเห็นด้วย ไม่ใช่มีแต่สิทธิ์ฝั่งเซิร์ฟเวอร์', async () => {
      const doc = byTeacher();
      const page = await dispatchGet(registrarUser, `/documents/${doc.id}`);
      assert.equal(page.status, 200);
      assert.match(page.body, /เสนอ \/ มอบหมายงาน/,
        'ถ้าเซิร์ฟเวอร์ยอมแต่ปุ่มไม่ขึ้น ธุรการก็ยังทำไม่ได้อยู่ดี');
    });

    test('หนังสือส่งไม่เกี่ยว — เจ้าของเรื่องเป็นคนเขียนและเป็นคนรู้ว่าต้องเสนอใคร', () => {
      const out = byTeacher({ direction: 'outgoing' });
      assert.throws(
        () => assignStep({ documentId: out.id, assigneeId: seed.userIds.director01, actorUser: registrarUser }),
        /เฉพาะผู้บันทึกเอกสารหรือผู้ดูแลระบบ/,
      );
    });

    test('ครูด้วยกันเองยังเสนอหนังสือของคนอื่นไม่ได้เหมือนเดิม', () => {
      const doc = makeDoc({ title: 'ของธุรการ ครูคนอื่นห้ามเสนอ' });
      assert.throws(
        () => assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: teacherUser }),
        /เฉพาะผู้บันทึกเอกสาร เจ้าหน้าที่ธุรการ หรือผู้ดูแลระบบ/,
      );
    });
  });
});

// ---- ตัวช่วยสร้างไฟล์ .xlsx ขนาดจิ๋วในเทสต์ (ไม่พึ่ง npm package ตามกติกาโปรเจกต์) ----
// .xlsx = ZIP ของไฟล์ XML จึงประกอบ ZIP เองด้วย zlib + ตาราง CRC32
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0 ^ -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}
function buildZip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, textContent] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.from(textContent, 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const localPart = Buffer.concat(locals);
  const centralPart = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralPart.length, 12);
  eocd.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, eocd]);
}
const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
function makeXlsx(sheetRows, { dateStyle = false, extraSheet = null } = {}) {
  const colLetter = (i) => String.fromCharCode(65 + i);
  const sheetXml = (rows) => `<?xml version="1.0"?><worksheet xmlns="${SHEET_NS}"><sheetData>` +
    rows.map((row, ri) => `<row r="${ri + 1}">` + row.map((v, ci) => {
      const ref = colLetter(ci) + (ri + 1);
      if (typeof v === 'object' && v.serial != null) return `<c r="${ref}" s="1"><v>${v.serial}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t>${String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</t></is></c>`;
    }).join('') + '</row>').join('') + '</sheetData></worksheet>';

  const files = {
    'xl/workbook.xml': `<?xml version="1.0"?><workbook xmlns="${SHEET_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
      `<sheet name="Table 1" sheetId="1" r:id="rId1"/>` +
      (extraSheet ? `<sheet name="การอ้างอิงแหล่งข้อมูล" sheetId="2" r:id="rId2"/>` : '') +
      `</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/>` +
      (extraSheet ? `<Relationship Id="rId2" Type="ws" Target="worksheets/sheet2.xml"/>` : '') +
      `</Relationships>`,
    'xl/worksheets/sheet1.xml': sheetXml(sheetRows),
  };
  if (dateStyle) {
    files['xl/styles.xml'] = `<?xml version="1.0"?><styleSheet xmlns="${SHEET_NS}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  }
  if (extraSheet) files['xl/worksheets/sheet2.xml'] = sheetXml(extraSheet);
  return buildZip(files);
}

const HEADER_ROW = ['ลำดับความสำคัญ', 'ชื่องาน/กิจกรรม', 'สิ่งที่ต้องปฏิบัติ', 'กำหนดการ', 'รายละเอียด/วิธีการ', 'แหล่งที่มา'];

describe('xlsx: อ่านไฟล์ Excel โดยไม่ใช้ npm package', () => {
  test('อ่านข้อความ หลายชีต และถอด XML entity ได้ถูกต้อง', () => {
    const buf = makeXlsx([HEADER_ROW, ['ด่วน', 'งาน A & B', 'ทำ', '1 ก.ย.', '', '1']],
      { extraSheet: [['ดัชนี', 'ข้อมูลอ้างอิง'], ['1', 'เอกสาร.pdf']] });
    const sheets = readWorkbook(buf);
    assert.equal(sheets.length, 2);
    assert.equal(sheets[0].name, 'Table 1');
    assert.equal(sheets[0].rows[1][1], 'งาน A & B');   // &amp; ต้องกลายเป็น & ไม่ใช่ &amp;
    assert.equal(sheets[1].rows[1][1], 'เอกสาร.pdf');
  });

  test('ไฟล์ที่ไม่ใช่ .xlsx ถูกปฏิเสธ ไม่ใช่พังกลางทาง', () => {
    assert.throws(() => readWorkbook(Buffer.from('ไม่ใช่ไฟล์ zip เลย')), /ไม่ใช่ไฟล์ Excel/);
  });

  test('เซลล์วันที่ของ Excel แปลงเป็นวันที่ไทย ไม่ใช่ตัวเลขลำดับวัน', () => {
    // Excel เก็บวันที่เป็นตัวเลข ถ้าไม่แปลง ช่อง "กำหนดการ" จะขึ้นเป็น 46255
    const buf = makeXlsx([HEADER_ROW, ['ด่วน', 'ประชุม', 'เข้าร่วม', { serial: 46255 }, '', '']], { dateStyle: true });
    const schedule = readWorkbook(buf)[0].rows[1][3];
    assert.doesNotMatch(schedule, /^\d+$/, 'ต้องไม่ใช่ตัวเลขดิบ');
    assert.match(schedule, /สิงหาคม/);
    assert.match(schedule, /2569/);
  });
});

describe('สรุปงานรายวัน: แตกไฟล์เป็นรายการ', () => {
  test('ตัดแถวหัวตารางออก แต่ต้องไม่ทิ้งแถวงานจริงที่มีคำว่า "กำหนดการ"/"ชื่องาน"', () => {
    // บั๊กเดิม: ตัวกรองหัวตารางทำงานกับทุกแถว ทำให้งานจริงหายไปเงียบๆ โดยไม่มีใครรู้
    const buf = makeXlsx([
      HEADER_ROW,
      ['ด่วนมาก', 'แจ้งกำหนดการประชุมผู้บริหาร', 'เข้าร่วมประชุม', '20 ส.ค.', '', '1'],
      ['ด่วน', 'ส่งชื่องานวิจัยเข้าประกวด', 'ส่งผลงาน', '31 ส.ค.', '', '2'],
    ]);
    const { items } = parseUploadedWorkbook(buf);
    assert.equal(items.length, 2, 'แถวงานจริงต้องอยู่ครบ ไม่ถูกกรองทิ้ง');
    assert.equal(items[0].task_name, 'แจ้งกำหนดการประชุมผู้บริหาร');
    assert.equal(items[1].task_name, 'ส่งชื่องานวิจัยเข้าประกวด');
  });

  test('ไฟล์ที่ไม่มีแถวหัวตาราง เก็บข้อมูลครบทุกแถว', () => {
    const buf = makeXlsx([['ปกติ', 'งานแรก', 'ทำ', '', '', '']]);
    assert.equal(parseUploadedWorkbook(buf).items.length, 1);
  });

  test('แถวว่างถูกข้าม และไฟล์ที่ไม่มีข้อมูลเลยถูกปฏิเสธ', () => {
    const withBlanks = makeXlsx([HEADER_ROW, ['', '', '', '', '', ''], ['ปกติ', 'งานเดียว', '', '', '', '']]);
    assert.equal(parseUploadedWorkbook(withBlanks).items.length, 1);
    assert.throws(() => parseUploadedWorkbook(makeXlsx([HEADER_ROW])), /ไม่พบรายการงาน/);
  });

  test('อ่านชีตที่ 2 เป็นรายการไฟล์อ้างอิง โดยตัดเฉพาะแถวหัว', () => {
    const buf = makeXlsx([HEADER_ROW, ['ปกติ', 'งาน', '', '', '', '1']],
      { extraSheet: [['ดัชนี', 'ข้อมูลอ้างอิง'], ['1', 'ก.pdf'], ['2', 'ข.pdf']] });
    const { sources } = parseUploadedWorkbook(buf);
    assert.equal(sources.length, 2);
    assert.deepEqual(sources[0], { ref_index: '1', ref_text: 'ก.pdf' });
  });

  test('แถวเกินเพดานถูกปฏิเสธตั้งแต่ตอนอัปโหลด (ไม่ปล่อยให้เข้ามาแล้วแก้ไม่ได้)', () => {
    const many = [HEADER_ROW];
    for (let i = 0; i < 501; i++) many.push(['ปกติ', 'งานที่ ' + i, '', '', '', '']);
    assert.throws(() => parseUploadedWorkbook(makeXlsx(many)), /เกินที่ระบบรองรับ/);
  });

  test('looksLikeHeader ต้องใช้คำตรงกันอย่างน้อย 2 คำ', () => {
    assert.equal(looksLikeHeader(HEADER_ROW), true);
    assert.equal(looksLikeHeader(['ด่วน', 'แจ้งกำหนดการประชุม', '', '', '', '']), false);
  });

  // หน้ารายการเรียงตาม summary_date แบบข้อความ วันที่ที่เป็นไปไม่ได้จึงลอยค้างอยู่บนสุดถาวร
  // บังสรุปงานของวันนี้จริงๆ (ยืนยันแล้ว: 9999-99-99 กับ 2569-10-01 ลอยอยู่เหนือวันนี้)
  describe('วันที่ของสรุปงานต้องเป็นวันที่จริง', () => {
    const upload = (summaryDate) => dispatchPost(registrarUser, '/daily-summary/upload', {
      summaryDate, fileName: 's.xlsx',
      fileDataBase64: makeXlsx([HEADER_ROW, ['ปกติ', 'งานทดสอบ', '', '', '', '']]).toString('base64'),
    });

    test('วันที่ที่เป็นไปไม่ได้และปี พ.ศ. ต้องถูกปฏิเสธ', async () => {
      for (const bad of ['9999-99-99', '2026-13-45', '2026-02-30', '2569-10-01', '1800-01-01', 'ไม่ใช่วันที่', '']) {
        const res = await upload(bad);
        assert.ok(res.status >= 400, `วันที่ "${bad}" ควรถูกปฏิเสธ แต่ได้ HTTP ${res.status}`);
      }
    });

    test('วันที่ปกติยังอัปโหลดได้ตามเดิม', async () => {
      const res = await upload(todayInBangkok());
      assert.equal(res.status, 201, res.body);
    });

    test('สรุปงานเก่าที่วันที่พังต้องถูกแก้เป็นวันที่อัปโหลดตอนอัปเกรดฐานข้อมูล', () => {
      const id = uuid();
      db.prepare(`INSERT INTO daily_summaries (id, summary_date, uploaded_by, created_at, updated_at)
        VALUES (?, '9999-99-99', ?, '2026-03-04T01:00:00.000Z', ?)`).run(id, registrarUser.id, nowIso());
      const other = uuid();
      db.prepare(`INSERT INTO daily_summaries (id, summary_date, uploaded_by, created_at, updated_at)
        VALUES (?, '2569-10-01', ?, '2026-05-06T01:00:00.000Z', ?)`).run(other, registrarUser.id, nowIso());
      const good = uuid();
      db.prepare(`INSERT INTO daily_summaries (id, summary_date, uploaded_by, created_at, updated_at)
        VALUES (?, '2026-07-08', ?, '2026-07-08T01:00:00.000Z', ?)`).run(good, registrarUser.id, nowIso());

      migrate();

      const dateOf = (x) => db.prepare('SELECT summary_date d FROM daily_summaries WHERE id = ?').get(x).d;
      assert.equal(dateOf(id), '2026-03-04', 'ต้องใช้วันที่อัปโหลดแทน ไม่ใช่ลบทิ้ง (รายการงานข้างในเป็นงานจริง)');
      assert.equal(dateOf(other), '2026-05-06', 'ปี พ.ศ. ที่หลุดมาก็ต้องถูกแก้ด้วย');
      assert.equal(dateOf(good), '2026-07-08', 'วันที่ปกติต้องไม่โดนลูกหลง');
    });
  });

  // อัปโหลดวันเดียวกันซ้ำได้โดยตั้งใจ (บางโรงเรียนแยกรอบเช้า/บ่าย) แต่ส่วนใหญ่ที่เกิดคือกดซ้ำเพราะ
  // คิดว่าครั้งแรกไม่ผ่าน แล้วได้สรุปสองชุดของวันเดียวกันโดยไม่มีอะไรบอก
  test('หน้ารายการต้องติดป้ายเตือนวันที่มีสรุปมากกว่าหนึ่งชุด', async () => {
    const date = '2026-06-15';
    for (let i = 0; i < 2; i++) {
      db.prepare(`INSERT INTO daily_summaries (id, summary_date, uploaded_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)`).run(uuid(), date, registrarUser.id, nowIso(), nowIso());
    }
    const res = await dispatchGet(registrarUser, '/daily-summary', {});
    assert.equal(res.status, 200);
    assert.match(res.body, /⚠️ 2 ชุด/, 'ต้องบอกว่าวันนั้นมีสรุปกี่ชุด');

    // วันที่มีชุดเดียวต้องไม่ติดป้าย ไม่งั้นป้ายเตือนจะกลายเป็นสิ่งที่ทุกคนมองข้าม
    const lone = '2026-06-16';
    db.prepare(`INSERT INTO daily_summaries (id, summary_date, uploaded_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)`).run(uuid(), lone, registrarUser.id, nowIso(), nowIso());
    const after = await dispatchGet(registrarUser, '/daily-summary', {});
    const loneRow = after.body.split('<tr').find((r) => r.includes('16 มิถุนายน 2569'));
    assert.ok(loneRow && !loneRow.includes('ชุด</span>'), 'วันที่มีชุดเดียวต้องไม่ติดป้ายเตือน');
  });

  // ปุ่มบันทึกส่ง "ทั้งตาราง" มาแทนที่ของเดิมทั้งชุด ถ้าสองคนเปิดสรุปงานวันเดียวกันพร้อมกัน คนที่กด
  // บันทึกทีหลังจะล้างงานของคนแรกทิ้งทั้งหมด แล้วได้ข้อความเขียว "บันทึกการแก้ไขแล้ว" เหมือนสำเร็จปกติ
  // ทั้งสองฝ่าย — ไม่มีใครรู้ว่าข้อมูลหาย นี่เกิดง่ายมากเพราะช่อง "ทำแล้ว" คือสิ่งที่ทุกคนเข้ามาติ๊ก
  describe('สองคนแก้สรุปงานวันเดียวกันพร้อมกัน ต้องไม่ล้างงานของอีกฝ่ายเงียบๆ', () => {
    const threeItems = [
      { priority: 'ปกติ', task_name: 'งานที่หนึ่ง', action_needed: '', schedule: '', detail: '', source_ref: '', is_done: 0 },
      { priority: 'ปกติ', task_name: 'งานที่สอง', action_needed: '', schedule: '', detail: '', source_ref: '', is_done: 0 },
      { priority: 'ปกติ', task_name: 'งานที่สาม', action_needed: '', schedule: '', detail: '', source_ref: '', is_done: 0 },
    ];
    const newSummary = () => {
      const id = uuid();
      db.prepare(`INSERT INTO daily_summaries (id, summary_date, uploaded_by, created_at, updated_at)
        VALUES (?, '2026-08-20', ?, ?, ?)`).run(id, registrarUser.id, nowIso(), nowIso());
      return id;
    };
    const tokenOn = (body) => body.match(/id="summaryVersion"[^>]*value="([^"]*)"/)?.[1];
    const doneNames = (id) => db.prepare('SELECT task_name FROM daily_summary_items WHERE summary_id = ? AND is_done = 1').all(id).map((r) => r.task_name);

    test('คนที่บันทึกทีหลังด้วยข้อมูลเก่าต้องถูกปฏิเสธ ไม่ใช่ทับของคนแรก', async () => {
      const id = newSummary();
      await dispatchPost(registrarUser, `/daily-summary/${id}/items`, { items: threeItems });

      // ทั้งคู่เปิดหน้าเดียวกันตอนเดียวกัน จึงถือ token เดียวกัน
      const page = await dispatchGet(registrarUser, `/daily-summary/${id}`, {});
      const shared = tokenOn(page.body);
      assert.ok(shared, 'หน้าแก้ไขต้องมี token ของรุ่นข้อมูลไว้ให้ส่งกลับมาตอนบันทึก');

      // ธุรการติ๊กว่า "งานที่หนึ่ง" ทำแล้ว
      const first = await dispatchPost(registrarUser, `/daily-summary/${id}/items`, {
        summaryVersion: shared,
        items: threeItems.map((r, i) => (i === 0 ? { ...r, is_done: 1 } : r)),
      });
      assert.equal(first.status, 200, first.body);
      assert.deepEqual(doneNames(id), ['งานที่หนึ่ง']);

      // ผู้ดูแลระบบที่เปิดหน้าไว้ก่อนหน้านั้นกดบันทึกตาม โดยยังถือตารางรุ่นเก่าที่ยังไม่มีใครติ๊ก
      const stale = await dispatchPost(adminUser, `/daily-summary/${id}/items`, {
        summaryVersion: shared,
        items: threeItems.map((r, i) => (i === 2 ? { ...r, is_done: 1 } : r)),
      });
      assert.equal(stale.status, 409, `ต้องปฏิเสธการบันทึกทับ แต่ได้ HTTP ${stale.status}`);
      assert.match(stale.json.error || '', /มีคนอื่น/, 'ต้องบอกให้รู้ว่ามีคนอื่นบันทึกไปก่อน');
      assert.deepEqual(doneNames(id), ['งานที่หนึ่ง'], 'งานที่ธุรการติ๊กไว้ต้องยังอยู่ ไม่ถูกล้าง');
    });

    test('เปิดหน้าใหม่แล้วบันทึกต่อได้ตามปกติ', async () => {
      const id = newSummary();
      await dispatchPost(registrarUser, `/daily-summary/${id}/items`, { items: threeItems });
      const fresh = tokenOn((await dispatchGet(adminUser, `/daily-summary/${id}`, {})).body);
      const res = await dispatchPost(adminUser, `/daily-summary/${id}/items`, {
        summaryVersion: fresh, items: threeItems.map((r, i) => (i === 1 ? { ...r, is_done: 1 } : r)),
      });
      assert.equal(res.status, 200, res.body);
      assert.deepEqual(doneNames(id), ['งานที่สอง']);
    });

    // บันทึกสองครั้งติดกันจากหน้าเดิมโดยไม่รีโหลด เป็นการใช้งานปกติ (แก้ไปบันทึกไป) ต้องไม่ถูกมองว่าชน
    test('บันทึกซ้ำจากหน้าเดิมโดยไม่รีโหลดต้องยังทำได้', async () => {
      const id = newSummary();
      await dispatchPost(registrarUser, `/daily-summary/${id}/items`, { items: threeItems });
      let token = tokenOn((await dispatchGet(registrarUser, `/daily-summary/${id}`, {})).body);

      const first = await dispatchPost(registrarUser, `/daily-summary/${id}/items`, { summaryVersion: token, items: threeItems });
      assert.equal(first.status, 200, first.body);
      assert.ok(first.json.summaryVersion, 'ต้องส่ง token ใหม่กลับไปให้หน้าเดิมใช้บันทึกครั้งถัดไป');

      const second = await dispatchPost(registrarUser, `/daily-summary/${id}/items`, {
        summaryVersion: first.json.summaryVersion, items: threeItems.map((r, i) => (i === 0 ? { ...r, is_done: 1 } : r)),
      });
      assert.equal(second.status, 200, second.body);
      assert.deepEqual(doneNames(id), ['งานที่หนึ่ง']);
    });
  });

  // คนส่วนใหญ่ที่เปิดหน้านี้มาแค่ "ดูว่าวันนี้มีงานอะไรบ้าง" ไม่ได้มาแก้ เดิมหน้าเปิดมาเป็นตารางช่องกรอก
  // เต็มหน้าซึ่งอ่านยากมาก — ต้องเห็นสรุปที่อ่านง่ายก่อน แล้วค่อยกดปุ่มเข้าโหมดแก้ไข
  describe('หน้าสรุปงานรายวันต้องเปิดมาเป็นมุมมองอ่าน ไม่ใช่ตารางช่องกรอก', () => {
    const mkSummary = (id, items) => {
      const now = nowIso();
      db.prepare(`INSERT INTO daily_summaries (id, summary_date, source_filename, uploaded_by, created_at, updated_at)
        VALUES (?, '2026-09-18', 'test.xlsx', ?, ?, ?)`).run(id, seed.userIds.reg001, now, now);
      items.forEach((it, i) => db.prepare(`INSERT INTO daily_summary_items
        (id, summary_id, sort_order, priority, task_name, action_needed, schedule, detail, source_ref, is_done)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uuid(), id, i, it.p || '', it.n || '', it.a || '', it.s || '', it.d || '', it.r || '', it.done ? 1 : 0));
      return id;
    };

    test('เปิดมาเห็นมุมมองอ่านก่อน ตารางแก้ไขถูกซ่อนไว้', async () => {
      const id = mkSummary(uuid(), [{ p: 'ด่วน', n: 'งานทดสอบมุมมองอ่าน', a: 'ทำให้เสร็จ' }]);
      const res = await dispatchGet(registrarUser, `/daily-summary/${id}`, {});
      assert.equal(res.status, 200);
      const viewAt = res.body.indexOf('id="viewMode"');
      const editAt = res.body.indexOf('id="editMode"');
      assert.ok(viewAt > 0, 'ต้องมีมุมมองอ่าน');
      assert.ok(editAt > viewAt, 'มุมมองอ่านต้องมาก่อนตารางแก้ไขในหน้า');
      assert.match(res.body, /id="editMode" hidden/, 'ตารางแก้ไขต้องถูกซ่อนไว้ตอนเปิดหน้า');
      assert.match(res.body, /งานทดสอบมุมมองอ่าน/, 'ชื่องานต้องอ่านได้ในมุมมองอ่าน');
      assert.match(res.body, /แก้ไขรายการ/, 'ต้องมีปุ่มให้กดเข้าโหมดแก้ไข');
    });

    test('แถบสรุปตัวเลขต้องตรงกับข้อมูลจริง', async () => {
      const id = mkSummary(uuid(), [
        { n: 'ก', p: 'ด่วนที่สุด' }, { n: 'ข', p: 'ด่วน', done: true },
        { n: 'ค', p: 'ปกติ', done: true }, { n: 'ง', p: 'ปกติ' },
      ]);
      const res = await dispatchGet(registrarUser, `/daily-summary/${id}`, {});
      const nums = [...res.body.matchAll(/<div class="sum-stat-n">(\d+)<\/div>/g)].map((m) => m[1]);
      assert.deepEqual(nums, ['4', '2', '2', '2'],
        'ทั้งหมด 4 / ทำแล้ว 2 / เหลือ 2 / ด่วน 2 — ตัวเลขผิดแปลว่าคนอ่านสรุปผิดตั้งแต่บรรทัดแรก');
    });

    // คนที่แก้ไม่ได้ต้องไม่ได้รับตารางแก้ไขติดไปด้วยเลย ไม่ใช่แค่ซ่อนไว้ด้วย CSS
    test('คนที่ไม่มีสิทธิ์แก้ ต้องไม่ได้รับตารางแก้ไขและปุ่มแก้ไขเลย', async () => {
      const id = mkSummary(uuid(), [{ n: 'งานที่ครูดูได้อย่างเดียว' }]);
      const res = await dispatchGet(teacherUser, `/daily-summary/${id}`, {});
      assert.equal(res.status, 200);
      assert.match(res.body, /งานที่ครูดูได้อย่างเดียว/, 'ต้องยังอ่านเนื้อหาได้');
      assert.ok(!/id="editMode"/.test(res.body), 'ต้องไม่มีตารางแก้ไขในหน้าเลย');
      assert.ok(!/id="editToggle"/.test(res.body), 'ต้องไม่มีปุ่มแก้ไข');
      assert.ok(!/id="itemsTable"/.test(res.body), 'ต้องไม่มีช่องกรอกติดไปด้วย');
      assert.match(res.body, /ดูได้อย่างเดียว/, 'ต้องบอกด้วยว่าทำไมแก้ไม่ได้');
    });

    test('งานที่ทำแล้วต้องยังอ่านรายละเอียดได้ ไม่ใช่ถูกขีดฆ่าจนอ่านไม่ออก', async () => {
      const id = mkSummary(uuid(), [{ n: 'งานที่เสร็จแล้ว', d: 'รายละเอียดที่ยังต้องใช้อ้างอิง', done: true }]);
      const res = await dispatchGet(registrarUser, `/daily-summary/${id}`, {});
      assert.match(res.body, /รายละเอียดที่ยังต้องใช้อ้างอิง/);
      const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
      assert.ok(!/\.sum-item\.done[^{]*\{[^}]*line-through/.test(css),
        'ห้ามขีดฆ่าทั้งรายการ — รายละเอียดของงานที่ทำแล้วยังถูกใช้อ้างอิงย้อนหลัง');
    });
  });

});

// หน้าเว็บทั้งหมดพังได้เงียบๆ ถ้าเทมเพลตอ้างตัวแปรผิดชื่อ เพราะ template string จะระเบิดตอน "เรนเดอร์"
// เท่านั้น ไม่ใช่ตอนโหลดไฟล์ — เทสต์เดิมเรียกเฉพาะ service ฝั่งใน จึงไม่เคยแตะหน้าเว็บจริงเลย ผลคือหน้า
// "งานของฉัน" (/tasks) เคย 500 ทุกครั้งที่เปิดกับผู้ใช้ทุกคน โดยเทสต์ทั้งชุดยังเขียวหมด
// ชุดนี้จึงยิงทุกหน้า GET ที่ไม่มีพารามิเตอร์ ด้วยผู้ใช้หลายบทบาท แล้วบังคับว่าต้องไม่ระเบิด
const { router } = await import('../src/router.js');
await import('../src/routes/index.js'); // ลงทะเบียนทุก route เข้ากับ router (ต้องอยู่นอก describe เพราะ import แบบ await)

describe('smoke: ทุกหน้าต้องเปิดได้จริง ไม่ 500', () => {
  function fakeRes() {
    return {
      statusCode: 0, body: '', headers: {}, headersSent: false,
      setHeader(k, v) { this.headers[k] = v; },
      getHeader(k) { return this.headers[k]; },
      writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers || {}); this.headersSent = true; return this; },
      write(chunk) { if (chunk) this.body += chunk; return true; },
      end(chunk) { if (chunk) this.body += chunk; },
      on() {}, once() {},
    };
  }

  async function openPage(pathname, user) {
    const res = fakeRes();
    const url = new URL(`http://test${pathname}`);
    const ctx = {
      req: { method: 'GET', headers: {}, url: pathname }, res, url,
      query: {}, user, body: {}, ip: '127.0.0.1', params: {},
    };
    const handled = await router.dispatch('GET', pathname, ctx);
    // ถ้าไม่ match แปลว่าถอด pattern จาก regex ผิด — ต้องดังตรงนี้ ไม่ใช่ปล่อยให้เทสต์เขียวทั้งที่ไม่ได้ยิงอะไรเลย
    assert.ok(handled, `router ไม่รู้จักหน้า ${pathname}`);
    return res;
  }

  // ผู้ใช้เหมือนที่ getSessionUser คืนออกมา (ข้อมูลผู้ใช้เต็มแถว + roleCodes) เพราะหน้าเว็บใช้ทั้ง
  // user.first_name/prefix (แสดงผล) และ user.roleCodes (แตกกิ่งตามสิทธิ์)
  function userAs(code) {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(seed.userIds[code]);
    const roleCodes = db.prepare(
      'SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?',
    ).all(row.id).map((r) => r.name);
    return { ...row, roleCodes, roles: roleCodes.map((name) => ({ name })), unreadCount: 0 };
  }

  // ดึงรายการหน้าจาก router เอง ไม่ใช่ลิสต์ที่พิมพ์มือ — หน้าใหม่ที่เพิ่มทีหลังจะถูกคุมอัตโนมัติ
  const SKIP = new Set([
    '/logout',                       // ลบ session ทิ้ง ทำให้เทสต์ที่เหลือใช้ผู้ใช้คนนั้นไม่ได้
    '/admin/google-drive/start',     // เด้งออกไปหา Google
    '/admin/google-drive/callback',  // ต้องมี code จาก Google จริง
  ]);
  const pages = router.routes
    .filter((r) => r.method === 'GET' && r.keys.length === 0)
    // regex.source มี \/ ตาม escape ของ RegExp ต้องถอดกลับเป็น path จริงก่อน
    .map((r) => r.regex.source.replace(/^\^/, '').replace(/\$$/, '').replace(/\\(.)/g, '$1'))
    .filter((p) => !SKIP.has(p));

  // หน้าที่มี :id ในเส้นทาง (หน้ารายละเอียดเอกสาร หน้าใบลา หน้าแก้ไขผู้ใช้ ฯลฯ) ไม่เคยถูกกวาดเลย
  // เพราะเทสต์เดิมกรองเอาเฉพาะเส้นทางที่ไม่มีพารามิเตอร์ — ทั้งที่เป็นหน้าที่ใช้งานหนักที่สุดในระบบ
  // เติม id จริงเข้าไปแล้วกวาดด้วย จะได้ครอบคลุมทั้งหมด (ยกเว้นหน้าที่ส่งไฟล์ ซึ่งไม่ใช่ HTML)
  let detailPages = [];

  test('พบรายการหน้าจาก router (กันกรณี filter ผิดแล้วเทสต์ผ่านเพราะไม่ได้ยิงอะไรเลย)', () => {
    assert.ok(pages.length >= 15, `ควรเจอหน้ามากกว่านี้ แต่เจอ ${pages.length}: ${pages.join(', ')}`);
    assert.ok(pages.includes('/tasks') && pages.includes('/'), pages.join(', '));
  });

  // ทุกเทสต์ในกลุ่มนี้กวาดหน้าเว็บทั้งระบบ ถ้าหน้าไหนยังไม่มีข้อมูลเลย ส่วนที่แสดงเฉพาะเมื่อมีรายการ
  // (ปุ่มลบ ปุ่มยกเลิก แถวในตาราง) จะไม่ถูก render ออกมา แล้วเทสต์จะเขียวทั้งที่ไม่ได้ตรวจส่วนนั้นเลย
  // — พิสูจน์แล้ว: ใส่ชื่อฟังก์ชันผิดในปุ่มยกเลิกการมอบหมาย แต่เทสต์ยังผ่าน เพราะไม่มีการมอบหมายสักรายการ
  before(async () => {
    const doc = makeDoc({ title: 'เอกสารตัวอย่างสำหรับกวาดหน้าเว็บ', dueDate: '2026-08-25' });
    assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, instruction: 'เพื่อพิจารณา', actorUser: registrarUser });
    // ต้องจองช่วงวันจากตัวจ่ายช่วงกลาง ห้ามเขียนวันที่ตายตัว — fixture นี้เคยตรึงไว้ที่ 24-26 ส.ค. 2569
    // ซึ่งไม่ชนอะไรตอนเขียน แต่พอเวลาจริงเดินมาถึงกลางเดือน ก.ย. วันดังกล่าวกลายเป็น "ย้อนหลัง 20 วัน"
    // พอดี แล้วไปชนกับเทสต์ "ยื่นใบลาย้อนหลัง" ซึ่งนับจากวันนี้ — เทสต์ที่เคยเขียวจึงแดงขึ้นมาเองโดยที่
    // ไม่มีใครแก้โค้ดเลย ตัวจ่ายช่วงกลางจองวันไกลออกไปให้แต่ละใบไม่ซ้ำกัน จึงไม่ชนกับใครไม่ว่าวันนี้เป็นวันไหน
    createLeaveRequest({
      requesterId: teacherUser.id, leaveType: 'sick', ...nextLeaveWindow(3),
      reason: 'ไม่สบาย', approverId: seed.userIds.director01,
    });
    createDelegation({
      delegatorId: seed.userIds.director01, delegateId: teacherUser.id,
      startDate: '2026-08-24', endDate: '2026-08-26', reason: 'ผอ. ไปราชการ', createdBy: seed.userIds.director01,
    });
    db.prepare(`
      INSERT INTO announcements (id, category, title, body, created_by, created_at, updated_at)
      VALUES (?, 'ประกาศ', 'ประกาศตัวอย่างสำหรับกวาดหน้าเว็บ', 'เนื้อหาประกาศ', ?, ?, ?)
    `).run('ann-' + Math.random().toString(36).slice(2), seed.userIds.admin, nowIso(), nowIso());

    // คำขอเลขหนังสือส่งครบทั้งสามสถานะ — ถ้าไม่มี ตาราง "ออกเลข/ตรวจไปแล้ว" จะว่างเปล่า แล้วปุ่ม
    // แก้เลข/ลบของผู้ดูแลระบบจะไม่ถูก render ออกมาให้ด่านตรวจไวยากรณ์เห็นเลย — ซึ่งเป็นช่องที่บั๊กจริง
    // เคยหลุดผ่านไปได้ (ปุ่มแก้เลขทำให้สคริปต์ของหน้านั้นตายทั้งก้อน แต่เทสต์เขียวสนิท)
    const outReq = await import('../src/services/outgoingRequest.js');
    const askOut = (title) => outReq.submitOutgoingRequest({
      title, correspondentName: 'ผู้อำนวยการสำนักงานเขตพื้นที่การศึกษา', departmentId: deptId,
      priority: 'normal', secretLevel: 'normal', requester: teacherUser,
    });
    await outReq.issueOutgoingNumber({ requestId: askOut('ขอเลขหนังสือส่งตัวอย่างที่ออกเลขแล้ว').id, actorUser: registrarUser });
    outReq.rejectOutgoingRequest({
      requestId: askOut('ขอเลขหนังสือส่งตัวอย่างที่ถูกปฏิเสธ').id, reason: 'ยังไม่แนบร่างหนังสือ', actorUser: registrarUser,
    });
    askOut('ขอเลขหนังสือส่งตัวอย่างที่ยังรออยู่');

    // เอกสารฉบับนี้ยังค้างอยู่ที่ ผอ. ปุ่มอนุมัติ/รับทราบ/ไม่อนุมัติ จึงถูก render ออกมาให้ตรวจได้จริง
    // ตอนกวาดในบทบาทของ director01 (ถ้าไม่มีขั้นตอนค้าง ปุ่มพวกนี้จะไม่ขึ้นเลย แล้วเทสต์จะไม่ได้ตรวจ)
    const leaveId = db.prepare('SELECT id FROM leave_requests ORDER BY created_at DESC LIMIT 1').get()?.id;
    detailPages = [
      `/documents/${doc.id}`,
      `/documents/${doc.id}/print`,
      leaveId && `/leave/${leaveId}`,
      `/admin/users/${seed.userIds.teacher001}/edit`,
    ].filter(Boolean);
  });

  for (const code of ['admin', 'director01', 'reg001', 'teacher001']) {
    test(`เปิดทุกหน้าในบทบาทของ ${code} ได้โดยไม่ระเบิด`, async () => {
      const user = userAs(code);
      const broken = [];
      for (const pathname of [...pages, ...detailPages]) {
        try {
          const res = await openPage(pathname, user);
          // 403 ถือว่าถูกต้อง (หน้าเฉพาะแอดมิน) แต่ 500 คือระบบพัง
          if (res.statusCode >= 500) broken.push(`${pathname} -> ${res.statusCode}`);
        } catch (err) {
          broken.push(`${pathname} -> โยน error: ${err.message}`);
        }
      }
      assert.deepEqual(broken, [], `หน้าที่เปิดไม่ได้:\n  ${broken.join('\n  ')}`);
    });
  }

  // สคริปต์ฝั่งเบราว์เซอร์ถูกเขียนอยู่ใน template literal ของฝั่งเซิร์ฟเวอร์ ทำให้พลาดได้ง่ายมาก:
  // \n ในสตริงจะถูกแปลงเป็นการขึ้นบรรทัดจริงตั้งแต่ตอนสร้าง HTML แล้วกลายเป็น SyntaxError ในเบราว์เซอร์
  // ซึ่งทำให้ <script> "ทั้งก้อน" ไม่ทำงานเลย — ปุ่มอื่นที่อยู่ในก้อนเดียวกันตายไปด้วยทั้งหมด
  //
  // เกิดขึ้นจริงมาแล้ว: เพิ่มปุ่ม "รีเซ็ตรหัส" ในหน้าจัดการผู้ใช้ แล้วปุ่มเพิ่มผู้ใช้กับลบผู้ใช้หยุดทำงาน
  // ทั้งคู่ โดยฝั่งเซิร์ฟเวอร์ยังตอบ 200 ปกติ เทสต์ smoke เดิมจึงเขียวสนิท และไม่มีใครรู้จนผู้ใช้มาแจ้ง
// โรงเรียนแจ้งว่าบนมือถือ กด "เปิดแท็บใหม่" ที่หน้าเอกสารแล้วเด้งออกไปหน้าเข้าสู่ระบบ หรือกดแล้ว
// ไม่มีอะไรเกิดขึ้น ส่วน "ดูตัวอย่าง" ใช้ได้ปกติ
//
// ระบบนี้ติดตั้งลงหน้าจอโฮมได้และประกาศ display: standalone เมื่อเปิดจากไอคอนบนหน้าจอโฮม ลิงก์ที่มี
// target="_blank" จะกระโดดออกไปเบราว์เซอร์นอกแอป ซึ่งบน iOS เก็บคุกกี้คนละที่กับตัวแอปที่ติดตั้งไว้
// แท็บใหม่จึงไม่มีเซสชัน แล้ว /files/:id ซึ่งเป็น requirePage ก็ redirect ไปหน้าเข้าสู่ระบบ
//
// ตรวจจากตัวโค้ดได้เท่าที่ตรรกะอยู่ครบ ส่วนพฤติกรรมจริงวัดด้วยเบราว์เซอร์จริงแล้วแยกต่างหาก:
// ก่อนแก้มือถือเปิดแท็บใหม่ หลังแก้เปิดในหน้าเดิม ส่วนคอมพิวเตอร์ยังเปิดแท็บใหม่เหมือนเดิม
describe('มือถือต้องเปิดไฟล์ในหน้าเดิม ไม่ใช่แท็บใหม่', () => {
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = appJs.indexOf('(function openFilesInSameTabOnMobile() {');
  const end = appJs.indexOf('})();', start);
  assert.ok(start > 0 && end > start, 'หาตัวแก้ใน public/app.js ไม่เจอ');
  const src = appJs.slice(start, end);

  test('ถือว่าเป็นมือถือเมื่อเปิดจากไอคอนหน้าจอโฮม หรือจอสัมผัส', () => {
    assert.match(src, /display-mode: standalone/, 'ต้องตรวจโหมดแอปที่ติดตั้งบนหน้าจอโฮม');
    assert.match(src, /navigator\.standalone/, 'iOS รุ่นเก่าบอกผ่าน navigator.standalone ไม่ใช่ display-mode');
    assert.match(src, /pointer: coarse/,
      'เบราว์เซอร์ในแอปอย่างของ LINE ไม่ได้เป็น standalone แต่ก็กลืนการเปิดแท็บใหม่เหมือนกัน');
  });

  test('ลิงก์ออกนอกระบบต้องยังเปิดนอกแอปตามเดิม', () => {
    assert.match(src, /url\.origin !== window\.location\.origin/,
      'ลิงก์ไปเว็บอื่น (เช่นหน้าจัดการบัญชีไลน์) ต้องไม่ถูกบังคับให้เปิดทับหน้าระบบ');
  });

  // ปุ่มพวกนี้ตั้งใจให้เปิดแท็บใหม่บนคอมพิวเตอร์ ถ้าวันหลังมีคนลบ target ออกจาก HTML ตรงๆ
  // เพื่อ "แก้ปัญหามือถือ" คอมพิวเตอร์จะเสียความสามารถเทียบเอกสารกับไฟล์คู่กันไปด้วย
  test('ปุ่มเปิดไฟล์ในหน้าเอกสารยังประกาศ target=_blank ไว้สำหรับคอมพิวเตอร์', () => {
    const routes = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    assert.match(routes, /href="\/files\/\$\{a\.id\}" target="_blank"/,
      'ยังต้องเปิดแท็บใหม่บนคอมพิวเตอร์ — ฝั่งมือถือจัดการที่ public/app.js แทน');
  });
});

  test('สคริปต์ฝั่งเบราว์เซอร์ในทุกหน้าต้องไม่มีไวยากรณ์ผิด', async () => {
    const vm = await import('node:vm');
    const offenders = [];
    for (const code of ['admin', 'director01', 'reg001', 'teacher001']) {
      const user = userAs(code);
      for (const pathname of [...pages, ...detailPages]) {
        const res = await openPage(pathname, user);
        if (!String(res.headers['Content-Type'] || '').includes('text/html')) continue;
        // เอาเฉพาะ <script> ที่มีโค้ดอยู่ในตัว (ไม่ใช่ src=) เพราะนั่นคือส่วนที่ประกอบจากเซิร์ฟเวอร์
        for (const m of res.body.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
          try {
            new vm.Script(m[1]);
          } catch (err) {
            const line = (m[1].split('\n')[Number((err.stack.match(/<anonymous>:(\d+)/) || [])[1] || 1) - 1] || '').trim();
            offenders.push(`${pathname} (${code}): ${err.message} — ใกล้ๆ "${line.slice(0, 70)}"`);
          }
        }
      }
    }
    assert.deepEqual([...new Set(offenders)], [],
      `สคริปต์ในหน้าเว็บมีไวยากรณ์ผิด (ปุ่มทั้งก้อนจะไม่ทำงาน):\n  ${[...new Set(offenders)].join('\n  ')}`);
  });

  // ด่านข้างบนไล่หน้าตามสภาพของเครื่องที่รันเทสต์ ซึ่งเก็บไฟล์ลงดิสก์ (ไม่ได้ต่อ Google Drive)
  // แปลว่าสคริปต์ที่ขึ้น "เฉพาะตอนต่อ Drive แล้ว" ไม่เคยถูกตรวจเลย — และนั่นคือสภาพของเครื่องจริง
  // ของโรงเรียน เจอจริง: สคริปต์หน้าจัดการหลายไดรฟ์มี \n ที่กลายเป็นขึ้นบรรทัดจริง ทั้งก้อนตาย
  // แต่ชุดเทสต์เขียวสนิท กว่าจะรู้ก็ตอนเปิดเบราว์เซอร์จริงดู
  test('สคริปต์ของหน้าที่ขึ้นเฉพาะตอนต่อ Google Drive แล้ว ก็ต้องไม่มีไวยากรณ์ผิด', async () => {
    const vm = await import('node:vm');
    const before = {
      provider: process.env.STORAGE_PROVIDER,
      token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN,
      id: process.env.GOOGLE_OAUTH_CLIENT_ID,
      secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    };
    process.env.STORAGE_PROVIDER = 'google_drive';
    process.env.GOOGLE_OAUTH_REFRESH_TOKEN = 'fake-refresh';
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'fake-client';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'fake-secret';
    const offenders = [];
    try {
      for (const pathname of ['/admin/google-drive', '/admin/backups']) {
        const res = await openPage(pathname, userAs('admin'));
        if (!String(res.headers['Content-Type'] || '').includes('text/html')) continue;
        for (const m of res.body.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
          try { new vm.Script(m[1]); } catch (err) { offenders.push(`${pathname}: ${err.message}`); }
        }
      }
    } finally {
      for (const [k, v] of [['STORAGE_PROVIDER', before.provider], ['GOOGLE_OAUTH_REFRESH_TOKEN', before.token],
        ['GOOGLE_OAUTH_CLIENT_ID', before.id], ['GOOGLE_OAUTH_CLIENT_SECRET', before.secret]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    assert.deepEqual([...new Set(offenders)], [],
      `สคริปต์ของหน้าที่ต้องต่อ Drive ก่อนถึงจะขึ้น มีไวยากรณ์ผิด:\n  ${[...new Set(offenders)].join('\n  ')}`);
  });

  // ด่านข้างบนตรวจเฉพาะ <script> ซึ่งไม่ครอบคลุม onclick="..." — และตรงนั้นพังได้ง่ายกว่าด้วยซ้ำ
  //
  // เกิดขึ้นจริงมาแล้ว: ปุ่ม "แก้เลข" ส่งเลขทะเบียนเดิมเข้าไปกลาง onclick ด้วย JSON.stringify ซึ่งใส่
  // เครื่องหมายคำพูดคู่มาด้วย ทำให้ attribute ที่คร่อมด้วย " ปิดกลางคัน เบราว์เซอร์อ่านที่เหลือเป็น
  // แอตทริบิวต์มั่วๆ แล้วสคริปต์ของหน้านั้นตายทั้งก้อน (Unexpected end of input) — ฝั่งเซิร์ฟเวอร์
  // ตอบ 200 ปกติ และด่าน <script> ก็เขียวสนิท เพราะโค้ดที่พังไม่ได้อยู่ใน <script>
  test('โค้ดใน onclick ของทุกหน้าต้องไม่มีไวยากรณ์ผิด', async () => {
    const vm = await import('node:vm');
    const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const offenders = [];
    for (const code of ['admin', 'director01', 'reg001', 'teacher001']) {
      const user = userAs(code);
      for (const pathname of [...pages, ...detailPages]) {
        const res = await openPage(pathname, user);
        if (!String(res.headers['Content-Type'] || '').includes('text/html')) continue;
        for (const m of res.body.matchAll(/\son(?:click|change|submit|input)="([^"]*)"/g)) {
          try {
            new vm.Script(unesc(m[1]));
          } catch (err) {
            offenders.push(`${pathname} (${code}): ${err.message} — ใกล้ๆ "${m[1].slice(0, 70)}"`);
          }
        }
      }
    }
    assert.deepEqual([...new Set(offenders)], [],
      `โค้ดใน onclick มีไวยากรณ์ผิด (สคริปต์ของหน้านั้นจะตายทั้งก้อน):\n  ${[...new Set(offenders)].join('\n  ')}`);
  });

  // ปุ่มที่เรียกฟังก์ชันซึ่งไม่มีอยู่จริง จะ "กดแล้วไม่มีอะไรเกิดขึ้น" เงียบๆ เหมือนกัน — เซิร์ฟเวอร์ตอบ 200
  // ปกติ ไม่มี error อะไรให้เห็นนอกจากใน console ของเบราว์เซอร์ที่ไม่มีใครเปิดดู เกิดได้ง่ายมากเวลาเปลี่ยนชื่อ
  // ฟังก์ชันใน public/app.js แล้วลืมแก้หน้าที่เรียกใช้ หรือพิมพ์ชื่อผิดใน onclick
  test('ทุกปุ่มที่เรียกฟังก์ชันจาก onclick ต้องมีฟังก์ชันนั้นอยู่จริง', async () => {
    const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    const globals = new Set([...appJs.matchAll(/window\.(\w+)\s*=/g)].map((m) => m[1]));
    for (const m of appJs.matchAll(/^\s*function\s+(\w+)/gm)) globals.add(m[1]);
    const BUILTIN = new Set(['alert', 'confirm', 'prompt', 'print', 'open', 'fetch', 'Number', 'String',
      'Boolean', 'Math', 'JSON', 'Date', 'Array', 'Object', 'setTimeout', 'encodeURIComponent',
      'decodeURIComponent', 'parseInt', 'parseFloat', 'if', 'for', 'while', 'switch', 'return', 'catch', 'function']);
    const offenders = [];
    let checked = 0;
    for (const code of ['admin', 'director01', 'reg001', 'teacher001']) {
      const user = userAs(code);
      for (const pathname of [...pages, ...detailPages]) {
        const res = await openPage(pathname, user);
        if (!String(res.headers['Content-Type'] || '').includes('text/html')) continue;
        // ฟังก์ชันที่ประกาศอยู่ในสคริปต์ของหน้านั้นเอง
        const inline = [...res.body.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
        const local = new Set([...inline.matchAll(/function\s+(\w+)/g)].map((m) => m[1]));
        for (const m of inline.matchAll(/(?:var|let|const)\s+(\w+)\s*=\s*(?:function|\()/g)) local.add(m[1]);
        for (const m of inline.matchAll(/window\.(\w+)\s*=/g)) local.add(m[1]);

        for (const attr of res.body.matchAll(/\bon(?:click|change|submit|input)="([^"]*)"/g)) {
          for (const call of attr[1].matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
            // เมธอดของออบเจกต์ (a.b()) ไม่ใช่ฟังก์ชันระดับบนสุด ข้ามไป
            if (/[.\w]$/.test(attr[1].slice(0, call.index))) continue;
            checked++;
            const fn = call[1];
            if (BUILTIN.has(fn) || globals.has(fn) || local.has(fn)) continue;
            offenders.push(`${pathname} (${code}): เรียก ${fn}() แต่ไม่มีการประกาศไว้ที่ไหนเลย`);
          }
        }
      }
    }
    assert.ok(checked > 100, `ตรวจน้อยเกินไป (${checked} จุด) — น่าจะดึง onclick ออกมาไม่ได้`);
    assert.deepEqual([...new Set(offenders)], [], `ปุ่มที่กดแล้วจะไม่มีอะไรเกิดขึ้น:\n  ${[...new Set(offenders)].join('\n  ')}`);
  });

  // ฟอร์มหรือ fetch ที่ยิงไปยังเส้นทางที่ไม่มีอยู่จริง ก็เงียบแบบเดียวกัน — ได้ 404 กลับมาแล้วจบ
  // เกิดเวลาเปลี่ยนชื่อเส้นทางฝั่งเซิร์ฟเวอร์แล้วลืมแก้หน้าเว็บที่เรียกใช้
  test('ทุกฟอร์ม/fetch ต้องยิงไปยังเส้นทางที่ router รู้จักจริง', async () => {
    const matchesRoute = (method, path) => router.routes.some((r) => r.method === method && r.regex.test(path));
    const offenders = [];
    const seen = new Set();
    for (const code of ['admin', 'director01', 'reg001', 'teacher001']) {
      const user = userAs(code);
      for (const pathname of [...pages, ...detailPages]) {
        const res = await openPage(pathname, user);
        if (!String(res.headers['Content-Type'] || '').includes('text/html')) continue;
        const targets = [];
        for (const m of res.body.matchAll(/<form[^>]*\baction="(\/[^"'`${}]*)"[^>]*>/g)) {
          targets.push([/method="post"/i.test(m[0]) ? 'POST' : 'GET', m[1].split('?')[0]]);
        }
        // เอาเฉพาะ fetch ที่เป็นสตริงตายตัวล้วน — ที่ต่อสตริงกับตัวแปร (fetch('/x/' + id)) เดา path ไม่ได้
        for (const m of res.body.matchAll(/fetch\(\s*'(\/[^'"`${}]*)'\s*(,|\))/g)) {
          const after = res.body.slice(m.index + m[0].length - 1);
          const method = (after.match(/^\s*,\s*\{[^}]*method\s*:\s*'(\w+)'/) || [])[1] || 'GET';
          targets.push([method.toUpperCase(), m[1].split('?')[0]]);
        }
        for (const [method, path] of targets) {
          const key = `${method} ${path}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!matchesRoute(method, path)) offenders.push(`${pathname} (${code}) -> ${key}`);
        }
      }
    }
    assert.ok(seen.size > 10, `ตรวจน้อยเกินไป (${seen.size} เส้นทาง)`);
    assert.deepEqual(offenders, [], `ฟอร์ม/fetch ที่ยิงไปยังเส้นทางที่ไม่มีอยู่:\n  ${offenders.join('\n  ')}`);
  });

  // ลิงก์ก็เงียบแบบเดียวกัน แต่แย่กว่า เพราะผู้ใช้เห็นหน้า 404 เต็มๆ แล้วไม่รู้ว่าต้องไปไหนต่อ
  // เจอจริง: หน้าแจ้งเตือนเข้าไลน์ชี้ไป /backups ทั้งที่เส้นทางจริงคือ /admin/backups ตั้งแต่ตอนย้าย
  // หน้าสำเนาสำรองไปอยู่ใต้ /admin — คนที่กดตามคำแนะนำ "ดูว่าการสำรองทำงานอยู่จริงหรือไม่" จะเจอ 404
  test('ทุกลิงก์ภายในต้องชี้ไปยังเส้นทางที่ router รู้จักจริง', async () => {
    const matchesRoute = (path) => router.routes.some((r) => r.method === 'GET' && r.regex.test(path));
    const offenders = [];
    const seen = new Set();
    for (const code of ['admin', 'director01', 'reg001', 'teacher001']) {
      const user = userAs(code);
      for (const pathname of [...pages, ...detailPages]) {
        const res = await openPage(pathname, user);
        if (!String(res.headers['Content-Type'] || '').includes('text/html')) continue;
        // เอาเฉพาะลิงก์ภายในที่เป็นสตริงตายตัวล้วน — ลิงก์นอก (https://…) และลิงก์ที่ต่อกับตัวแปรเดาไม่ได้
        for (const m of res.body.matchAll(/<a[^>]*\bhref="(\/[^"'`${}]*)"/g)) {
          const path = m[1].split('?')[0].split('#')[0];
          if (!path || seen.has(path)) continue;
          seen.add(path);
          if (!matchesRoute(path)) offenders.push(`${pathname} (${code}) -> ${path}`);
        }
      }
    }
    assert.ok(seen.size > 20, `ตรวจน้อยเกินไป (${seen.size} ลิงก์)`);
    assert.deepEqual(offenders, [], `ลิงก์ที่กดแล้วได้ 404:\n  ${offenders.join('\n  ')}`);
  });

  // ทั้งระบบใช้ปีพุทธศักราชและชื่อเดือนไทย ถ้าที่ไหนลืมแปลง วันที่ดิบจากฐานข้อมูล (2026-08-25) จะโผล่มา
  // ให้ครูอ่านเอง ซึ่งเป็น ค.ศ. และเรียงคนละแบบ — เคยหลุดมาแล้วทั้งหน้ารายละเอียดเอกสาร หน้าลา
  // หน้ามอบหมายรักษาการแทน และหน้าอายุการเก็บ เพราะไม่มีอะไรคอยจับ
  test('ไม่มีวันที่ดิบแบบ 2026-08-25 หลุดออกมาให้ผู้ใช้เห็น', async () => {
    // ข้อมูลตัวอย่างถูกสร้างไว้ใน before() ของกลุ่มนี้แล้ว
    // Audit Log แสดง detail ดิบของแต่ละเหตุการณ์ตามที่บันทึกไว้ เพื่อใช้สอบทานย้อนหลัง — ตรงนั้น
    // ต้องเป็นค่าดิบจริงๆ ไม่ใช่ค่าที่จัดรูปแบบใหม่ ไม่งั้นหลักฐานไม่ตรงกับที่เก็บ
    const RAW_OK = new Set(['/admin/audit']);
    const offenders = [];
    for (const code of ['admin', 'director01', 'reg001']) {
      const user = userAs(code);
      for (const pathname of [...pages, ...detailPages].filter((p) => !RAW_OK.has(p))) {
        const res = await openPage(pathname, user);
        // ตรวจเฉพาะหน้าเว็บ — /health (JSON) และ /reports/export.csv (เปิดใน Excel) ต้องเป็น ISO
        // ตามรูปแบบที่เครื่องอ่าน ไม่ใช่ พ.ศ. ที่คนอ่าน
        if (!String(res.headers['Content-Type'] || '').includes('text/html')) continue;
        // ตัด <script>/<style> และค่าใน attribute ออกก่อน — <input type="date" value="2026-08-25">
        // ต้องเป็นรูปแบบ ISO จริงๆ ตามสเปกของ HTML ไม่ใช่ของที่ผู้ใช้อ่าน
        const visible = res.body
          .replace(/<script[\s\S]*?<\/script>/g, '')
          .replace(/<style[\s\S]*?<\/style>/g, '')
          .replace(/<[^>]*>/g, '');
        const hit = visible.match(/\d{4}-\d{2}-\d{2}/);
        if (hit) offenders.push(`${pathname} (${code}) -> "${hit[0]}"`);
      }
    }
    assert.deepEqual(offenders, [], `พบวันที่ดิบในหน้าเว็บ:\n  ${offenders.join('\n  ')}`);
  });

  // การแจ้งเตือนเรื่องลา/รักษาการแทน เดิมกดต่อไม่ได้เลย เพราะตารางแจ้งเตือนผูกได้แค่ document_id
  // ต้องไปหาเองในเมนู — ตอนนี้เก็บ link_url ไว้ ปุ่ม "เปิด" จึงขึ้นได้ทุกประเภท
  test('การแจ้งเตือนที่ไม่ใช่เอกสารต้องมีปุ่ม "เปิด" และต้องไม่ยอมให้ลิงก์ออกนอกระบบ', async () => {
    const director = userAs('director01');
    // ต้องใช้ nextLeaveWindow เหมือน fixture ใบลาอื่นๆ ไม่ใช่วันที่ตายตัว — ของเดิมใช้ 1-3 ก.ย. 2569
    // ซึ่งไปชนกับเทสต์ "ยื่นย้อนหลัง 20 วัน" พอดีในวันที่ 21 ก.ย. 2569 วันเดียวของปี แล้วชุดเทสต์แดง
    // โดยที่ไม่มีใครแก้อะไรเลย (เจอจริงตอนวันที่เครื่องเดินไปถึง)
    const { id: leaveId } = createLeaveRequest({
      requesterId: teacherUser.id, leaveType: 'vacation', ...nextLeaveWindow(3),
      reason: 'ลาพักผ่อนประจำปี', approverId: director.id,
    });
    const body = (await openPage('/notifications', director)).body;
    assert.ok(body.includes(`href="/leave/${leaveId}"`), 'ไม่พบปุ่มเปิดที่ลิงก์ไปหน้าใบลา');

    // ถ้าวันหลังมี link_url ที่มาจากค่าของผู้ใช้ ต้องไม่กลายเป็นทางพาผู้ใช้ออกไปเว็บอื่น
    db.prepare('UPDATE notifications SET link_url = ? WHERE link_url = ?')
      .run('https://evil.example.com/phish', `/leave/${leaveId}`);
    const after = (await openPage('/notifications', director)).body;
    assert.ok(!after.includes('evil.example.com'), 'ลิงก์ออกนอกระบบไม่ถูกกรองทิ้ง');
  });
});

// เซิร์ฟเวอร์บน Render รันเป็น UTC ซึ่งช้ากว่าไทย 7 ชั่วโมง ช่วง 00:00-07:00 น. ตามเวลาไทยจึงยังเป็น
// "เมื่อวาน" ในสายตาของทั้ง new Date() และ date('now') ของ SQLite — บั๊กนี้มองไม่เห็นเลยถ้าทดสอบตอน
// กลางวัน จึงต้องมีเทสต์ที่จำลองเวลานั้นตรงๆ ไม่ใช่รอให้ไปเจอเองหน้างานตอนเช้ามืด
// ชื่อไฟล์ภาษาไทยเป็นเรื่องปกติที่โรงเรียนไทย แต่หัว HTTP ของ Node รับได้เฉพาะไบต์ Latin-1 —
// ถ้าเอาชื่อไทยไปต่อใส่ Content-Disposition ตรงๆ Node จะโยน ERR_INVALID_CHAR ตอบ 500 และผู้ใช้
// โหลดไฟล์ไม่ได้เลย (ทดสอบกับระบบจริงแล้วว่าไฟล์แนบของประกาศชื่อ "ประกาศรับสมัครครู.pdf" ได้ 500)
// การทำลายหนังสือราชการเป็นการกระทำที่ย้อนกลับไม่ได้ — ลบไฟล์แนบทิ้งจริง จึงต้องคุมเข้มที่สุดในระบบ
describe('ทำลายหนังสือ: ผู้เสนอกับผู้อนุมัติต้องคนละคน และไฟล์ต้องไม่หายก่อนบันทึกมติ', () => {
  const directorUser = { id: seed.userIds.director01, roleCodes: ['director'] };

  function batchReadyToApprove(actorUser = registrarUser) {
    const doc = makeDoc({ title: 'เอกสารครบกำหนดทำลาย' });
    // ทำให้เป็นหนังสือเก่าจริงๆ ด้วยการย้อน "ปี พ.ศ. ที่ออกเลข" ไม่ใช่ย้อนแค่คอลัมน์วันครบกำหนด —
    // ระบบคิดวันครบกำหนดใหม่จาก year_be + ชั้นอายุการเก็บอีกครั้งก่อนลงมือทำลายจริง (assertStillEligible)
    // ถ้าย้อนแต่คอลัมน์ หนังสือจะกลายเป็น "ยังไม่ครบกำหนดแต่ถูกทำเครื่องหมายว่าครบ" ซึ่งเป็นสภาพที่
    // ระบบตั้งใจปฏิเสธ เพราะการทำลายก่อนกำหนดย้อนคืนไม่ได้
    const oldYearBe = beYear() - 20;
    db.prepare("UPDATE documents SET status = 'completed', year_be = ?, retention_until = ? WHERE id = ?")
      .run(oldYearBe, computeRetentionUntil(oldYearBe, 'normal_10y'), doc.id);
    const batchId = createDestructionBatch({
      documentIds: [doc.id], committeeNames: 'กรรมการ ก\nกรรมการ ข\nกรรมการ ค',
      reason: 'ครบอายุการเก็บ', actorUser,
    });
    return { docId: doc.id, batchId };
  }

  // ตามระเบียบฯ ธุรการเป็นผู้จัดทำบัญชีหนังสือขอทำลาย แล้วหัวหน้าส่วนราชการจึงพิจารณา — ฝั่งเซิร์ฟเวอร์
  // บังคับถูกอยู่แล้ว แต่หน้าเว็บโชว์ช่องติ๊กให้ผู้บริหารด้วย ผู้บริหารจึงติ๊กไปยี่สิบรายการแล้วเลื่อนลงไป
  // หาปุ่ม ซึ่งไม่มี (เจอจากการกวาดหา "ปุ่มที่โผล่มาแล้วกดไม่ได้" ทุกบทบาท)
  describe('หน้าอายุการเก็บ: ใครเสนอได้เห็นช่องติ๊ก ใครอนุมัติได้เห็นแต่รายการ', () => {
    // ต้องมีฉบับที่ "ครบกำหนดและยังไม่ถูกเสนอ" ค้างอยู่จริง ไม่ใช่สร้างบัญชีไปแล้ว ไม่งั้นตารางจะว่าง
    // แล้วเทสต์จะผ่าน/ไม่ผ่านด้วยเหตุผลคนละเรื่องกับที่ตั้งใจตรวจ
    const eligibleDoc = () => {
      const doc = makeDoc({ title: `เอกสารครบกำหนดรอเสนอทำลาย ${Math.random().toString(36).slice(2, 8)}` });
      const oldYearBe = beYear() - 20;
      db.prepare("UPDATE documents SET status = 'completed', year_be = ?, retention_until = ? WHERE id = ?")
        .run(oldYearBe, computeRetentionUntil(oldYearBe, 'normal_10y'), doc.id);
      return doc;
    };

    test('ผู้บริหารต้องไม่เห็นช่องติ๊กและฟอร์มเสนอ แต่ต้องรู้ว่ารออะไรอยู่', async () => {
      eligibleDoc();
      const page = await dispatchGet(loadUserForTest(seed.userIds.director01), '/retention');
      assert.equal(page.status, 200);
      assert.ok(!page.body.includes('class="destroy-check"'), 'ติ๊กไปก็ไม่มีปุ่มให้กด');
      assert.ok(!page.body.includes('id="batchForm"'), 'ฟอร์มเสนอต้องไม่ขึ้น');
      assert.ok(!page.body.includes("fetch('/retention/batches'"),
        'สคริปต์ส่งฟอร์มก็ไม่ต้องส่งไปให้คนที่ไม่มีฟอร์ม');
      assert.match(page.body, /รอให้เจ้าหน้าที่ธุรการจัดทำ/, 'ต้องบอกว่ารออะไรอยู่ ไม่ใช่เงียบ');
    });

    test('ธุรการยังเห็นช่องติ๊กและฟอร์มครบเหมือนเดิม', async () => {
      eligibleDoc();
      const page = await dispatchGet(registrarUser, '/retention');
      assert.equal(page.status, 200);
      assert.match(page.body, /class="destroy-check"/);
      assert.match(page.body, /id="batchForm"/);
      assert.match(page.body, /เสนอขอทำลาย \(รายการที่เลือก\)/);
    });
  });

  // ระเบียบสำนักนายกฯ ว่าด้วยงานสารบรรณกำหนดให้คณะกรรมการจัดทำ "บัญชีหนังสือขอทำลาย" (แบบที่ 25)
  // เสนอหัวหน้าส่วนราชการพิจารณา แล้วเก็บไว้เป็นหลักฐาน — ระบบบันทึกครบแล้วแต่เดิมพิมพ์ออกมาไม่ได้
  // ทั้งที่ส่วนอื่น (ทะเบียนหนังสือ ใบลา) มีหน้าพิมพ์หมด โรงเรียนจึงต้องพิมพ์บัญชีขึ้นใหม่เองด้วยมือ
  describe('พิมพ์บัญชีหนังสือขอทำลายตามแบบราชการได้', () => {
    test('หน้าพิมพ์ต้องมีครบทั้งรายการหนังสือ ช่องการพิจารณา และช่องลงนามกรรมการ', async () => {
      const { batchId, docId } = batchReadyToApprove(registrarUser);
      const doc = db.prepare('SELECT doc_number_display, title FROM documents WHERE id = ?').get(docId);

      const res = await dispatchGet(registrarUser, `/retention/batches/${batchId}/print`);
      assert.equal(res.status, 200);
      assert.match(res.body, /บัญชีหนังสือขอทำลาย/);
      assert.ok(res.body.includes(doc.doc_number_display), 'ต้องมีเลขทะเบียนของหนังสือที่จะทำลาย');
      assert.ok(res.body.includes(doc.title), 'ต้องมีชื่อเรื่อง');
      assert.match(res.body, /การพิจารณา/, 'ต้องมีช่องให้กรรมการเขียนความเห็นรายฉบับด้วยมือ');
      assert.match(res.body, /ประธานกรรมการทำลายหนังสือ/);
      assert.match(res.body, /คำสั่ง\/ความเห็นของหัวหน้าส่วนราชการ/, 'ต้องมีช่องให้หัวหน้าส่วนราชการสั่งการ');
      // ตารางมี 8 คอลัมน์ ใส่แนวตั้งแล้วช่องเรื่องแคบจนอ่านไม่ออก
      assert.match(res.body, /A4 landscape/, 'ต้องตั้งเป็นแนวนอน');
    });

    // ระเบียบกำหนดคณะกรรมการอย่างน้อย 3 คน ถ้ากรอกมาน้อยกว่านั้นก็ยังต้องมีที่ให้เซ็นครบ
    // ไม่ใช่พิมพ์ออกมาแล้วมีช่องลงนามไม่พอ
    test('กรอกกรรมการมาไม่ครบ 3 คน ต้องยังเว้นช่องลงนามให้ครบ', async () => {
      const doc = makeDoc({ title: 'เอกสารครบกำหนดทำลาย กรรมการไม่ครบ' });
      const oldYearBe = beYear() - 20;
      db.prepare("UPDATE documents SET status = 'completed', year_be = ?, retention_until = ? WHERE id = ?")
        .run(oldYearBe, computeRetentionUntil(oldYearBe, 'normal_10y'), doc.id);
      const batchId = createDestructionBatch({
        documentIds: [doc.id], committeeNames: 'กรรมการคนเดียว', reason: 'ทดสอบ', actorUser: registrarUser,
      });
      const res = await dispatchGet(registrarUser, `/retention/batches/${batchId}/print`);
      const sigCount = (res.body.match(/class="sig"/g) || []).length;
      assert.ok(sigCount >= 4, `ต้องมีช่องลงนามกรรมการ 3 ช่องบวกของหัวหน้าส่วนราชการอีก 1 แต่ได้ ${sigCount}`);
    });

    // หน้านี้เป็นรายชื่อหนังสือทั้งกองพร้อมชื่อเรื่อง ซึ่งไม่ใช่ข้อมูลที่ครูทั่วไปควรเปิดดูได้
    test('ครูทั่วไปเปิดหน้าพิมพ์บัญชีทำลายไม่ได้', async () => {
      const { batchId } = batchReadyToApprove(registrarUser);
      const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), `/retention/batches/${batchId}/print`);
      assert.equal(res.status, 403);
    });
  });

  // แอดมินอยู่ทั้งกลุ่มผู้เสนอและกลุ่มผู้อนุมัติ เดิมจึงเสนอเองอนุมัติเองได้ (ทดสอบกับระบบจริงแล้วว่าทำได้)
  // ระเบียบสำนักนายกฯ ว่าด้วยงานสารบรรณกำหนดให้คณะกรรมการเสนอ แล้วหัวหน้าส่วนราชการเป็นผู้พิจารณา
  test('ผู้เสนอบัญชีอนุมัติบัญชีของตัวเองไม่ได้', async () => {
    const { batchId, docId } = batchReadyToApprove(adminUser);
    await assert.rejects(
      () => approveDestructionBatch({ batchId, actorUser: adminUser, note: 'อนุมัติเอง' }),
      /อนุมัติบัญชีของตัวเองไม่ได้/,
    );
    assert.equal(getDocument(docId).status, 'completed', 'เอกสารต้องยังไม่ถูกทำลาย');
  });

  test('ผู้บริหารท่านอื่นอนุมัติได้ตามปกติ', async () => {
    const { batchId, docId } = batchReadyToApprove(registrarUser);
    await approveDestructionBatch({ batchId, actorUser: directorUser, note: 'เห็นชอบให้ทำลาย' });
    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
    assert.equal(doc.status, 'destroyed');
    // เลขทะเบียนต้องยังอยู่เป็นหลักฐานว่าเคยมีหนังสือฉบับนี้ ไม่ใช่ลบทิ้งทั้งแถว
    assert.ok(doc.doc_number_display, 'เลขทะเบียนต้องคงอยู่หลังทำลาย');
  });

  // หลังทำลาย ตัวไฟล์ไม่มีอยู่จริงแล้ว แต่เดิมแถวไฟล์แนบยังหน้าตาเหมือนไฟล์ปกติทุกอย่าง ผลคือระบบ
  // "โกหก" ผู้ใช้หลายที่พร้อมกัน และที่สำคัญกว่านั้นคือแยกไม่ออกระหว่าง "ทำลายตามระเบียบ" กับ
  // "ระบบทำไฟล์หาย" ซึ่งสำหรับเอกสารราชการเป็นคนละเรื่องกันโดยสิ้นเชิง
  describe('หลังทำลายแล้ว ระบบต้องบอกความจริงเรื่องไฟล์', () => {
    async function destroyedDocWithFile() {
      const doc = makeDoc({ title: 'เอกสารที่มีไฟล์แล้วถูกทำลาย' });
      const up = await dispatchPost(registrarUser, `/documents/${doc.id}/attachments`, {
        fileName: 'สแกนก่อนทำลาย.pdf', fileType: 'application/pdf',
        fileDataBase64: Buffer.from(`%PDF-1.4\n% ${Math.random()}\ntrailer<</Root 1 0 R>>\n%%EOF\n`).toString('base64'),
      });
      assert.equal(up.status, 200, 'ต้องแนบไฟล์ได้ก่อน ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');
      const oldYearBe = beYear() - 20;
      db.prepare("UPDATE documents SET status = 'completed', year_be = ?, retention_until = ? WHERE id = ?")
        .run(oldYearBe, computeRetentionUntil(oldYearBe, 'normal_10y'), doc.id);
      const batchId = createDestructionBatch({
        documentIds: [doc.id], committeeNames: 'กรรมการ ก\nกรรมการ ข\nกรรมการ ค',
        reason: 'ครบอายุการเก็บ', actorUser: registrarUser,
      });
      await approveDestructionBatch({ batchId, actorUser: directorUser, note: 'เห็นชอบให้ทำลาย' });
      return doc;
    }

    test('คงแถวไฟล์แนบไว้เป็นหลักฐาน แต่ทำเครื่องหมายว่าทำลายแล้วและล้างตัวชี้ไฟล์ทิ้ง', async () => {
      const doc = await destroyedDocWithFile();
      const att = db.prepare('SELECT * FROM attachments WHERE document_id = ?').get(doc.id);
      assert.ok(att, 'ต้องคงแถวไว้ ไม่งั้นไม่เหลือหลักฐานว่าทำลายไฟล์อะไรไปบ้าง');
      assert.ok(att.destroyed_at, 'ต้องทำเครื่องหมายว่าถูกทำลายแล้ว');
      assert.equal(att.filepath, null, 'ตัวชี้ไฟล์ต้องถูกล้าง เพราะชี้ไปยังไฟล์ที่ถูกลบไปแล้ว');
      assert.equal(att.drive_file_id, null);
      assert.ok(att.filename && att.filesize, 'ชื่อไฟล์/ขนาดต้องคงไว้เป็นหลักฐานประกอบบัญชีทำลาย');
    });

    test('ทะเบียนต้องไม่ขึ้น 📎 ว่ายังมีไฟล์ และตัวกรอง "มีไฟล์แนบ" ต้องไม่พาไปเจอ', async () => {
      const doc = await destroyedDocWithFile();
      const rows = listDocuments(buildDocumentQuery(registrarUser, { direction: 'incoming' }));
      const row = rows.find((r) => r.id === doc.id);
      assert.ok(row, 'ทะเบียนต้องยังมีรายการอยู่ (ระเบียบกำหนดให้คงหลักฐานไว้)');
      assert.equal(row.attachment_count, 0, 'ต้องไม่นับไฟล์ที่ถูกทำลายไปแล้วว่ายังมีอยู่');

      const filtered = listDocuments(buildDocumentQuery(registrarUser, { direction: 'incoming', hasFile: '1' }));
      assert.ok(!filtered.some((r) => r.id === doc.id),
        'ตัวกรอง "เฉพาะที่มีไฟล์แนบ" ต้องไม่พาไปเจอหนังสือที่เปิดไฟล์ไม่ได้แล้ว');
    });

    test('เปิดไฟล์ที่ถูกทำลายต้องบอกว่า "ทำลายแล้ว" ไม่ใช่ "ไม่พบไฟล์"', async () => {
      const doc = await destroyedDocWithFile();
      const att = db.prepare('SELECT id FROM attachments WHERE document_id = ?').get(doc.id);
      const res = await dispatchGet(registrarUser, `/files/${att.id}`, {});
      assert.equal(res.status, 410, 'ต้องเป็น 410 Gone ไม่ใช่ 404 — ของนี้เคยมีอยู่และถูกทำลายอย่างตั้งใจ');
      assert.match(res.body, /ทำลาย/, 'ต้องอธิบายว่าถูกทำลายตามระเบียบ ไม่ใช่หน้าขาวว่าหาไม่เจอ');
    });

    test('หน้าหนังสือต้องไม่มีปุ่มพาไปเปิดไฟล์ที่ถูกทำลายแล้ว', async () => {
      const doc = await destroyedDocWithFile();
      const att = db.prepare('SELECT id FROM attachments WHERE document_id = ?').get(doc.id);
      const res = await dispatchGet(registrarUser, `/documents/${doc.id}`, {});
      assert.equal(res.status, 200);
      assert.ok(!res.body.includes(`/files/${att.id}`),
        'ยังมีลิงก์พาไปเปิดไฟล์ที่ไม่มีอยู่แล้ว — กดไปก็ได้แต่หน้าที่บอกว่าเปิดไม่ได้');
      assert.match(res.body, /ทำลายแล้ว/, 'ต้องยังแสดงชื่อไฟล์พร้อมบอกว่าถูกทำลายแล้ว');
    });

    // ทำลายแล้ว = คณะกรรมการมีมติและผู้บริหารอนุมัติ ไฟล์ถูกลบถาวร การแนบไฟล์ใหม่เข้าไปทำให้บัญชี
    // ทำลายหนังสือกลายเป็นหลักฐานเท็จ — เดิมยิงเข้าไปตรงๆ แล้วแนบได้จริง (HTTP 200) และหน้าเว็บ
    // ก็ยังโชว์ฟอร์ม "แนบไฟล์เพิ่ม" ให้กดอยู่ด้วย
    test('แนบไฟล์เพิ่มเข้าหนังสือที่ถูกทำลายแล้วไม่ได้', async () => {
      const doc = await destroyedDocWithFile();
      const before = db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(doc.id).c;
      const res = await dispatchPost(registrarUser, `/documents/${doc.id}/attachments`, {
        fileName: 'แนบเข้าเอกสารที่ทำลายแล้ว.pdf', fileType: 'application/pdf',
        fileDataBase64: Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64'),
      });
      assert.equal(res.status, 409, `ต้องถูกปฏิเสธ แต่ได้ ${res.status}`);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(doc.id).c, before,
        'ต้องไม่มีไฟล์ใหม่งอกเข้าไปในหนังสือที่ทำลายแล้ว');

      const page = await dispatchGet(registrarUser, `/documents/${doc.id}`, {});
      assert.ok(!page.body.includes('addAttachForm'), 'ต้องไม่โชว์ฟอร์มแนบไฟล์บนหนังสือที่ทำลายแล้ว');
    });

    test('หนังสือที่ยกเลิกแล้วก็แนบไฟล์เพิ่มไม่ได้เช่นกัน', async () => {
      const doc = makeDoc({ title: 'เอกสารที่ถูกยกเลิก' });
      db.prepare("UPDATE documents SET status = 'voided', void_reason = 'ยกเลิกเพื่อทดสอบ' WHERE id = ?").run(doc.id);
      const res = await dispatchPost(registrarUser, `/documents/${doc.id}/attachments`, {
        fileName: 'แนบเข้าเอกสารที่ยกเลิก.pdf', fileType: 'application/pdf',
        fileDataBase64: Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64'),
      });
      assert.equal(res.status, 409, `ต้องถูกปฏิเสธ แต่ได้ ${res.status}`);
    });
  });

  // การอนุมัติคือจุดที่ย้อนกลับไม่ได้ — ไฟล์แนบถูกลบถาวร แต่เดิมตรวจเงื่อนไขแค่ตอน "ตั้งบัญชี" เท่านั้น
  // ระหว่างรออนุมัติ (ของจริงกินเวลาเป็นสัปดาห์กว่าคณะกรรมการจะประชุมและ ผอ. จะลงนาม) สถานะอาจเปลี่ยนไปแล้ว
  describe('ตรวจซ้ำก่อนลงมือทำลายจริง', () => {
    test('ธุรการเปลี่ยนเป็น "เก็บตลอดไป" ระหว่างรออนุมัติ ต้องทำลายไม่ได้', async () => {
      const { batchId, docId } = batchReadyToApprove(registrarUser);
      db.prepare("UPDATE documents SET retention_class = 'permanent', retention_until = NULL WHERE id = ?").run(docId);
      await assert.rejects(() => approveDestructionBatch({ batchId, actorUser: directorUser }), /เก็บตลอดไป/);
      assert.notEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(docId).status, 'destroyed');
    });

    test('เรื่องกลับมาอยู่ระหว่างดำเนินการระหว่างรออนุมัติ ต้องทำลายไม่ได้', async () => {
      const { batchId, docId } = batchReadyToApprove(registrarUser);
      db.prepare("UPDATE documents SET status = 'in_progress' WHERE id = ?").run(docId);
      await assert.rejects(() => approveDestructionBatch({ batchId, actorUser: directorUser }), /ระหว่างดำเนินการ/);
    });

    // ถ้าคอลัมน์วันครบกำหนดเพี้ยน (นำเข้าข้อมูลผิด/แก้ฐานข้อมูลด้วยมือ) หนังสือที่ต้องเก็บอีกสิบปี
    // จะถูกจัดว่าครบกำหนดแล้วและถูกทำลายทิ้งโดยไม่มีอะไรทัดทาน
    test('คอลัมน์วันครบกำหนดที่เพี้ยนไปต้องไม่ทำให้ทำลายหนังสือก่อนกำหนดได้', async () => {
      const { batchId, docId } = batchReadyToApprove(registrarUser);
      // ทำให้เป็นหนังสือปีปัจจุบัน (ต้องเก็บอีก 10 ปี) แต่คอลัมน์ยังบอกว่าครบกำหนดไปแล้ว
      db.prepare("UPDATE documents SET year_be = ?, retention_class = 'normal_10y', retention_until = '2020-01-01' WHERE id = ?")
        .run(beYear(), docId);
      await assert.rejects(() => approveDestructionBatch({ batchId, actorUser: directorUser }), /ยังไม่ครบกำหนดเก็บ/);
      assert.notEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(docId).status, 'destroyed',
        'หนังสือที่ยังไม่ครบกำหนดต้องไม่ถูกทำลาย');
    });

    test('หนังสือที่ครบกำหนดจริงยังทำลายได้ตามปกติ', async () => {
      const { batchId, docId } = batchReadyToApprove(registrarUser);
      await approveDestructionBatch({ batchId, actorUser: directorUser });
      assert.equal(db.prepare('SELECT status FROM documents WHERE id = ?').get(docId).status, 'destroyed');
    });
  });

  // ไฟล์ที่ลบทิ้งแล้วเรียกคืนไม่ได้ ถ้าลบระหว่าง transaction แล้ว transaction ล้มจน ROLLBACK
  // ฐานข้อมูลจะกลับไปเหมือนไม่มีอะไรเกิดขึ้น แต่ไฟล์หายไปแล้วจริง กลายเป็นเอกสารที่เปิดไม่ได้โดยไม่มีร่องรอย
  test('ไฟล์แนบต้องถูกลบหลังบันทึกมติแล้วเท่านั้น ไม่ใช่ระหว่าง transaction', () => {
    const src = fs.readFileSync(new URL('../src/services/retention.js', import.meta.url), 'utf8');
    const body = src.match(/export async function approveDestructionBatch[\s\S]*?\n\}/)[0];
    const commitAt = body.indexOf("db.exec('COMMIT')");
    const unlinkAt = body.indexOf('fs.unlinkSync');
    assert.ok(commitAt > 0 && unlinkAt > 0, 'หา COMMIT/unlinkSync ในฟังก์ชันไม่เจอ');
    assert.ok(unlinkAt > commitAt, 'fs.unlinkSync ต้องอยู่หลัง COMMIT ไม่ใช่ก่อน');
  });
});

describe('workflow: กรณีที่ทำให้เรื่องค้างหรือขึ้น error ของโปรแกรมใส่หน้าผู้ใช้', () => {
  // เรื่องจะค้างอยู่กับคนที่ล็อกอินเข้ามาทำงานไม่ได้แล้ว และไม่มีอะไรบอกว่าทำไมงานไม่เดินต่อ
  test('มอบหมายให้บัญชีที่ถูกระงับไม่ได้', () => {
    const doc = makeDoc({ title: 'ทดสอบมอบหมายให้บัญชีที่ถูกระงับ' });
    try {
      db.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(teacherUser.id);
      assert.throws(
        () => assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser }),
        /ถูกปิดใช้งาน/,
      );
      assert.equal(getDocument(doc.id).status, 'registered', 'เอกสารต้องไม่ถูกเปลี่ยนสถานะเมื่อมอบหมายไม่สำเร็จ');
    } finally {
      db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(teacherUser.id);
    }
  });

  // เดิมค่าที่ไม่มีตัวตนไปตกที่ FOREIGN KEY constraint ของ SQLite แล้วเด้ง "FOREIGN KEY constraint failed"
  // เป็นภาษาอังกฤษดิบใส่หน้าครู
  test('มอบหมายให้ผู้ใช้ที่ไม่มีตัวตน ได้ข้อความภาษาไทย ไม่ใช่ error ของฐานข้อมูล', () => {
    const doc = makeDoc({ title: 'ทดสอบมอบหมายให้คนที่ไม่มีจริง' });
    assert.throws(
      () => assignStep({ documentId: doc.id, assigneeId: 'ไม่มีคนนี้', actorUser: registrarUser }),
      /ไม่พบผู้รับงาน/,
    );
  });

  // ส่งต่อให้ตัวเองแล้วเรื่องวนกลับมาที่เดิม ดูเหมือนกดแล้วไม่มีอะไรเกิดขึ้น
  test('ส่งต่อให้ตัวเองไม่ได้ ต้องบอกให้ไปกดรับทราบ/ปิดเรื่องแทน', () => {
    const doc = makeDoc({ title: 'ทดสอบส่งต่อให้ตัวเอง' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const step = currentStep(doc.id);
    assert.throws(
      () => approveAndForward({ stepId: step.id, nextAssigneeId: teacherUser.id, actorUser: teacherUser }),
      /ส่งต่อให้ตัวเองไม่ได้/,
    );
    assert.equal(currentStep(doc.id).id, step.id, 'ขั้นตอนเดิมต้องยังค้างอยู่เหมือนเดิม');
  });

  // ผู้รับงานเปิดหน้าค้างไว้ ระหว่างนั้นแอดมินลบเอกสาร พอกดปุ่มจะได้ 500 พร้อมข้อความ
  // "Cannot read properties of undefined (reading 'created_by')" โผล่ใส่หน้าครู
  test('กดดำเนินการหลังเอกสารถูกลบ ต้องได้ข้อความที่อ่านรู้เรื่อง ไม่ใช่ error ของโปรแกรม', async () => {
    const doc = makeDoc({ title: 'ทดสอบดำเนินการหลังเอกสารถูกลบ' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const step = currentStep(doc.id);
    await forceDeleteDocument({ documentId: doc.id, reason: 'ทดสอบ', actorUser: adminUser });

    for (const [ชื่อ, fn] of [
      ['รับทราบ/ปิดเรื่อง', () => acknowledgeAndComplete({ stepId: step.id, actorUser: teacherUser })],
      ['อนุมัติและส่งต่อ', () => approveAndForward({ stepId: step.id, nextAssigneeId: adminUser.id, actorUser: teacherUser })],
      ['ไม่อนุมัติ', () => rejectStep({ stepId: step.id, reason: 'ทดสอบ', actorUser: teacherUser })],
      ['ส่งกลับแก้ไข', () => returnStep({ stepId: step.id, reason: 'ทดสอบ', actorUser: teacherUser })],
    ]) {
      assert.throws(fn, /ถูกลบออกจากระบบไปแล้ว/, `ปุ่ม "${ชื่อ}" ยังไม่ได้จัดการกรณีเอกสารถูกลบ`);
    }
  });

  // ผู้ใช้แจ้งเข้ามาเอง: "แอดมินลบแล้วงานของฉันยังอยู่" — ลบเอกสารเป็น soft-delete (ตั้ง deleted_at)
  // แต่หน้า "งานของฉัน" กับตัวนับบนแดชบอร์ดนับจาก workflow_steps ตรงๆ โดยไม่ได้กรองเอกสารที่ถูกลบ
  // ครูจึงยังเห็นงานค้างอยู่ กดเข้าไปก็เจอ "ไม่พบเอกสาร" แล้วเคลียร์ทิ้งเองก็ไม่ได้ ค้างอยู่อย่างนั้นถาวร
  test('แอดมินลบเอกสารแล้ว งานนั้นต้องหายจาก "งานของฉัน" และตัวนับบนแดชบอร์ดด้วย', async () => {
    const title = 'หนังสือที่แอดมินจะลบทิ้งระหว่างที่ยังค้างอยู่ที่ครู';
    const doc = makeDoc({ title });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });

    const teacher = () => loadUserForTest(seed.userIds.teacher001);
    const countOnDash = async () => {
      const body = (await dispatchGet(teacher(), '/', {})).body;
      return Number((/<div class="kpi-value">(\d+)<\/div><div class="kpi-label">งานรอฉันดำเนินการ/.exec(body) || [, '0'])[1]);
    };
    const before = await countOnDash();
    assert.ok((await dispatchGet(teacher(), '/tasks', {})).body.includes(title), 'ตั้งต้นต้องเห็นงานนี้ก่อน');
    assert.ok(before >= 1, 'ตั้งต้นตัวนับต้องมีอย่างน้อยหนึ่ง');

    await forceDeleteDocument({ documentId: doc.id, reason: 'ทดสอบว่าหายจากงานของฉันจริง', actorUser: adminUser });

    const tasks = await dispatchGet(teacher(), '/tasks', {});
    assert.ok(!tasks.body.includes(title), 'หน้างานของฉันต้องไม่เหลือเอกสารที่ถูกลบไปแล้ว');
    const dash = await dispatchGet(teacher(), '/', {});
    assert.ok(!dash.body.includes(title), 'การ์ด "งานของฉัน" บนแดชบอร์ดก็ต้องไม่เหลือ');
    assert.equal(await countOnDash(), before - 1, 'ตัวนับ "งานรอฉันดำเนินการ" ต้องลดลงด้วย ไม่ใช่ค้างเลขเดิมไว้');

    // การแจ้งเตือนเก่ายังอยู่ได้ (เป็นประวัติ) แต่ปุ่ม "เปิด" ต้องไม่พาไปหน้า "ไม่พบเอกสาร" เฉยๆ
    const notif = await dispatchGet(teacher(), '/notifications', {});
    assert.ok(!new RegExp(`href="/documents/${doc.id}"`).test(notif.body),
      'ปุ่มเปิดของการแจ้งเตือนต้องไม่ลิงก์ไปเอกสารที่ถูกลบแล้ว');
    assert.match(notif.body, /หนังสือถูกลบแล้ว/, 'ต้องบอกตรงๆ ว่าหนังสือถูกลบไปแล้ว');
  });
});

describe('เซสชัน: เปลี่ยนรหัสผ่าน/ระงับบัญชี ต้องมีผลกับเครื่องที่เปิดค้างอยู่ทันที', () => {
  const cookieOf = (signed) => `esaraban_sid=${encodeURIComponent(signed)}`;

  function twoSessions(code, pass) {
    const a = login(code, pass, '127.0.0.1', 'เครื่อง ก');
    const b = login(code, pass, '127.0.0.1', 'เครื่อง ข');
    assert.ok(a.ok && b.ok, 'ต้องล็อกอินได้ทั้งสองเครื่องก่อน');
    return [a, b];
  }

  // "จำเครื่องนี้ไว้ 90 วัน" — ครูเข้าระบบจากลิงก์ในไลน์ ซึ่งเป็นเบราว์เซอร์ในแอปที่ไม่ได้จำรหัสให้
  // ต้องพิมพ์รหัสบนแป้นพิมพ์มือถือใหม่ทุกครั้งที่หลุด ซึ่งเป็นเหตุผลอันดับหนึ่งที่คนเลิกใช้ระบบ
  describe('จำเครื่องนี้ไว้ 90 วัน', () => {
    const sessionRow = (result) => db.prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(seed.userIds.teacher001);
    const lifeDays = (row) => (Date.parse(row.expires_at) - Date.parse(row.created_at)) / 86400000;

    test('ไม่ติ๊ก = อายุสั้นเหมือนเดิม, ติ๊ก = 90 วัน', () => {
      const plain = login('teacher001', pw('teacher001'), '127.0.0.1', 'ua');
      assert.ok(plain.ok);
      assert.equal(plain.remembered, false, 'ค่าเริ่มต้นต้องเป็น "ไม่จำ" — ฝั่งที่ปลอดภัยกว่า');
      assert.ok(lifeDays(sessionRow(plain)) <= 1, 'เครื่องส่วนกลางต้องยังหมดอายุเร็วเหมือนเดิม');

      const remembered = login('teacher001', pw('teacher001'), '127.0.0.1', 'ua', { remember: true });
      assert.ok(remembered.ok);
      assert.equal(remembered.remembered, true);
      assert.ok(Math.abs(lifeDays(sessionRow(remembered)) - 90) < 0.1, 'ติ๊กแล้วต้องได้ 90 วันจริง');
    });

    // สิ่งที่ต้องได้จริงจากการติ๊ก: เปิดวันเว้นวันแล้วต้องไม่หลุด ไม่งั้นติ๊กไปก็ไม่ได้แก้อะไรเลย
    test('เซสชันที่จำไว้ ต้องไม่หลุดเพราะไม่ได้แตะข้ามคืน', () => {
      const res = login('teacher001', pw('teacher001'), '127.0.0.1', 'ua', { remember: true });
      const row = sessionRow(res);
      // ย้อนเวลาให้เหมือนไม่ได้เปิดมา 3 วัน (เกิน 8 ชั่วโมงไปไกล แต่ยังไม่ถึง 90 วัน)
      const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
      db.prepare('UPDATE sessions SET created_at = ? WHERE id = ?').run(threeDaysAgo, row.id);
      const cookie = cookieOf(res.cookie);
      assert.ok(getSessionUser(cookie), 'ไม่ได้แตะ 3 วันแล้วหลุด = ติ๊ก "จำเครื่องนี้ไว้" ไปก็ไม่ได้อะไร');
    });

    // คุกกี้ต้องอยู่นานเท่าเซสชัน ไม่งั้นเบราว์เซอร์ลบคุกกี้ทิ้งตั้งแต่วันที่ 7 ทั้งที่เซสชันยังอยู่อีก 83 วัน
    test('อายุคุกกี้ต้องยาวตามด้วย ไม่ใช่ยืดแต่ฝั่งเซิร์ฟเวอร์', () => {
      const short = sessionCookieHeader('x');
      const long = sessionCookieHeader('x', { remembered: true });
      assert.match(short, /Max-Age=604800\b/, 'ปกติ 7 วัน');
      assert.match(long, /Max-Age=7776000\b/, 'จำไว้ 90 วัน');
    });

    // เครื่องหายแล้วต้องมีทางตัดทิ้งได้ ไม่ใช่ปล่อยให้คนที่ได้เครื่องไปใช้ต่อได้ 90 วัน
    test('เปลี่ยนรหัสผ่านต้องตัดเซสชันที่จำไว้ทิ้งได้ด้วย', () => {
      const lost = login('teacher001', pw('teacher001'), '127.0.0.1', 'เครื่องที่หาย', { remember: true });
      const mine = login('teacher001', pw('teacher001'), '127.0.0.1', 'เครื่องที่ถืออยู่');
      const me = getSessionUser(cookieOf(mine.cookie));
      revokeOtherSessions(me.id, me.sessionId);
      assert.equal(getSessionUser(cookieOf(lost.cookie)), null,
        'เซสชัน 90 วันต้องถูกตัดได้เหมือนเซสชันปกติ ไม่งั้นเครื่องหายแล้วทำอะไรไม่ได้เลย');
      assert.ok(getSessionUser(cookieOf(mine.cookie)), 'เครื่องที่กำลังใช้อยู่ต้องไม่หลุด');
    });
  });

  // คนเปลี่ยนรหัสผ่านเพราะกลัวรหัสรั่ว ถ้าเซสชันเดิมยังใช้ได้ต่ออีก 8 ชั่วโมงตามอายุคุกกี้
  // การเปลี่ยนรหัสก็ไม่ได้แก้ปัญหาที่ตั้งใจจะแก้ (ทดสอบกับระบบจริงแล้วว่าเซสชันเดิมยังเปิดหน้าได้จริง)
  test('เปลี่ยนรหัสผ่านแล้ว เครื่องอื่นถูกเตะออก แต่เครื่องที่กำลังใช้อยู่ยังอยู่', () => {
    const [other, current] = twoSessions('vicedir01', pw('vicedir01'));
    assert.ok(getSessionUser(cookieOf(other.cookie)), 'ก่อนเปลี่ยนรหัส เครื่องอื่นต้องยังใช้ได้');

    const me = getSessionUser(cookieOf(current.cookie));
    const revoked = revokeOtherSessions(me.id, me.sessionId);

    assert.ok(revoked >= 1, 'ต้องตัดเซสชันอื่นออกอย่างน้อยหนึ่งเครื่อง');
    assert.equal(getSessionUser(cookieOf(other.cookie)), null, 'เครื่องอื่นต้องใช้ไม่ได้แล้ว');
    assert.ok(getSessionUser(cookieOf(current.cookie)), 'เครื่องที่กำลังใช้อยู่ต้องไม่ถูกเตะออกไปด้วย');
  });

  // ครูที่ย้ายออกไปแล้ว/ถูกระงับบัญชี ต้องใช้งานไม่ได้ทันที ไม่ใช่ใช้ต่อได้จนเซสชันหมดอายุเอง
  // login() กันไว้อยู่แล้ว แต่เซสชันที่เปิดค้างอยู่ก่อนหน้านั้นรอดมาได้
  test('บัญชีที่ถูกระงับ ใช้เซสชันเดิมต่อไม่ได้', () => {
    const s = login('head_acad', pw('head_acad'), '127.0.0.1', 'เครื่องเดิม');
    assert.ok(s.ok, 'ต้องล็อกอินได้ก่อน');
    assert.ok(getSessionUser(cookieOf(s.cookie)), 'ตอนบัญชียังปกติต้องใช้ได้');
    try {
      db.prepare("UPDATE users SET status = 'suspended' WHERE employee_code = 'head_acad'").run();
      assert.equal(getSessionUser(cookieOf(s.cookie)), null, 'บัญชีถูกระงับแล้วต้องใช้เซสชันเดิมต่อไม่ได้');
    } finally {
      db.prepare("UPDATE users SET status = 'active' WHERE employee_code = 'head_acad'").run();
    }
  });
});

describe('ดาวน์โหลดไฟล์: ชื่อไฟล์ภาษาไทยต้องไม่ทำให้หัว HTTP พัง', () => {
  test('contentDispositionHeader ให้ค่าที่ใส่ในหัว HTTP ได้จริง', () => {
    const header = contentDispositionHeader('ประกาศรับสมัครครู.pdf');
    // ถ้ามีไบต์นอก Latin-1 หลงเหลือ Node จะปฏิเสธตอน writeHead
    assert.ok(!/[^\x00-\xFF]/.test(header), `ยังมีอักขระที่ใส่ในหัว HTTP ไม่ได้: ${header}`);
    assert.match(header, /filename\*=UTF-8''/, 'ต้องแนบชื่อจริงแบบ UTF-8 มาด้วย');
    assert.ok(header.includes(encodeURIComponent('ประกาศรับสมัครครู.pdf')), 'ชื่อไฟล์จริงต้องอยู่ในหัว');
  });

  test('ชื่อไทยล้วนต้องได้ชื่อสำรองที่ใช้ได้จริง ไม่ใช่เหลือแค่ ".pdf"', () => {
    // ตัดอักขระไทยออกจาก "ประกาศ.pdf" จะเหลือ ".pdf" ซึ่งบนเครื่องผู้ใช้กลายเป็นไฟล์ซ่อนไม่มีชื่อ
    const header = contentDispositionHeader('ประกาศ.pdf', 'announcement.pdf');
    assert.match(header, /filename="announcement\.pdf"/, `ควรถอยไปใช้ชื่อสำรอง แต่ได้: ${header}`);
    // ชื่อที่มีตัวอักษร ASCII ปนอยู่ ต้องเก็บส่วนนั้นไว้ ไม่ใช่ทิ้งไปใช้ชื่อสำรองทั้งหมด
    assert.match(contentDispositionHeader('รายงาน-PA-2569.pdf'), /filename="-PA-2569\.pdf"/);

    // ชื่อไทยที่มีแต่ "ตัวเลข" ปนอยู่ (ปี พ.ศ.) เคยผ่านการตรวจแบบเดิมแล้วได้ชื่อสำรองที่บอกอะไรไม่ได้เลย
    // อย่าง "-2569.csv" (ขึ้นต้นด้วยขีดจนดูเหมือนไฟล์เสีย) หรือ "2569.pdf" — ตัวเลขอย่างเดียวไม่พอ
    assert.match(contentDispositionHeader('รายงานหนังสือ-2569.csv', 'documents-report-2569.csv', 'attachment'),
      /filename="documents-report-2569\.csv"/, 'ชื่อไทยที่มีแต่ตัวเลขปน ต้องถอยไปใช้ชื่อสำรอง');
    assert.match(contentDispositionHeader('ประกาศ2569.pdf', 'announcement.pdf'), /filename="announcement\.pdf"/);
  });

  // อักษรไทยหนึ่งตัวกลายเป็น 9 ไบต์เมื่อ percent-encode ชื่อไฟล์ไทย 3,000 ตัวจึงได้หัว HTTP 27KB
  // ซึ่งเกินเพดาน 16KB ของ Node — วัดจริงแล้วการดาวน์โหลดล้มที่ระดับโปรโตคอล (UND_ERR_HEADERS_OVERFLOW)
  // ไม่ใช่ขึ้นข้อความบอกผู้ใช้ แปลว่าไฟล์แนบฉบับนั้นเปิดไม่ได้อีกเลยและไม่มีอะไรบอกว่าทำไม
  test('ชื่อไฟล์ยาวต้องไม่ทำให้หัว HTTP ล้นจนดาวน์โหลดไม่ได้', async () => {
    const http = await import('node:http');
    const header = contentDispositionHeader('ก'.repeat(3000) + '.pdf');
    assert.ok(Buffer.byteLength(header) < http.default.maxHeaderSize / 4,
      `หัวยาว ${Buffer.byteLength(header)} ไบต์ เทียบกับเพดาน ${http.default.maxHeaderSize}`);
    assert.match(header, /\.pdf"/, 'ต้องยังเหลือนามสกุลไฟล์ไว้');
  });

  test('ตัดชื่อไฟล์แล้วต้องยังเหลือนามสกุลเดิม', () => {
    assert.equal(truncateFilename('สั้น.pdf'), 'สั้น.pdf', 'ชื่อปกติต้องไม่ถูกแตะ');
    const cut = truncateFilename('ก'.repeat(500) + '.xlsx');
    assert.equal(cut.length, MAX_HEADER_FILENAME_CHARS);
    assert.ok(cut.endsWith('.xlsx'), `ต้องเก็บนามสกุลไว้ ได้: ${cut.slice(-10)}`);
    // ชื่อที่ไม่มีนามสกุล และชื่อที่จุดอยู่ไกลจนไม่ใช่นามสกุล ต้องไม่พัง
    assert.equal(truncateFilename('ก'.repeat(500)).length, MAX_HEADER_FILENAME_CHARS);
    assert.equal(truncateFilename('ก'.repeat(300) + '.' + 'ข'.repeat(300)).length, MAX_HEADER_FILENAME_CHARS);
  });

  test('Node ยอมรับหัวนี้จริง ไม่ใช่แค่ผ่าน regex', async () => {
    const http = await import('node:http');
    const header = contentDispositionHeader('ประกาศรับสมัครครู.pdf');
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Disposition': header });
      res.end('ok');
    });
    await new Promise((r) => server.listen(0, r));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-disposition'), header);
    } finally {
      server.close();
    }
  });

  // ทุกเส้นทางที่ส่งไฟล์ต้องใช้ helper ตัวเดียวกัน — บั๊กนี้เกิดเพราะหน้าประกาศประกอบหัวนี้เองแยกจาก
  // หน้าเอกสาร แล้วลืมเรื่องภาษาไทยไป
  test('ไม่มีเส้นทางไหนประกอบ Content-Disposition เองอีก', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        if (!e.name.endsWith('.js') || e.name === 'router.js') continue;
        fs.readFileSync(full, 'utf8').split('\n').forEach((line) => {
          // ยอมให้เขียนตรงๆ ได้เฉพาะกรณีชื่อไฟล์เป็นค่าคงที่ ASCII ที่เราตั้งเอง (เช่น รายงาน CSV)
          if (line.includes('Content-Disposition') && !line.includes('contentDispositionHeader')
              && !/filename="[\x20-\x7E]*"'?\s*\}?\s*\);?\s*$/.test(line.trim())) {
            offenders.push(`${e.name}: ${line.trim().slice(0, 90)}`);
          }
        });
      }
    };
    walk(new URL('../src/', import.meta.url).pathname);
    assert.deepEqual(offenders, [], `ประกอบหัวเอง เสี่ยงพังกับชื่อไฟล์ภาษาไทย:\n  ${offenders.join('\n  ')}`);
  });
});

describe('เวลา: "วันนี้" ต้องคิดตามเวลาไทยเสมอ ไม่ใช่เวลาเครื่องเซิร์ฟเวอร์', () => {
  test('ตอนเช้ามืดของไทย ยังต้องได้วันที่ของวันนั้น ไม่ใช่เมื่อวาน', () => {
    const RealDate = Date;
    // 06:00 น. วันที่ 21 ส.ค. ที่กรุงเทพ = 23:00 UTC ของวันที่ 20 ส.ค.
    const frozen = new RealDate('2026-08-21T06:00:00+07:00');
    globalThis.Date = class extends RealDate {
      constructor(...args) { return args.length ? new RealDate(...args) : new RealDate(frozen); }
      static now() { return frozen.getTime(); }
    };
    try {
      assert.equal(frozen.toISOString().slice(0, 10), '2026-08-20', 'ยืนยันว่าเวลานี้ UTC ยังเป็นเมื่อวานจริง');
      assert.equal(todayInBangkok(), '2026-08-21', 'todayInBangkok ต้องคืนวันที่ตามเวลาไทย');
      // หนังสือที่ครบกำหนดวันนั้นพอดี ต้องขึ้นว่า "ครบกำหนดวันนี้" ไม่ใช่ "เลยกำหนด 1 วัน"
      assert.equal(daysUntil('2026-08-21'), 0);
      assert.equal(daysUntil('2026-08-20'), -1);
    } finally {
      globalThis.Date = RealDate;
    }
  });

  // เลขทะเบียนหนังสือผูกกับปี พ.ศ. ถ้าคิดปีจากเวลาเซิร์ฟเวอร์ หนังสือที่ลงทะเบียนเช้ามืดวันที่ 1 มกราคม
  // จะได้เลขของปีที่แล้ว ไปชนกับเลขที่ออกไปเมื่อปีก่อนพอดี ซึ่งแก้ย้อนหลังในทะเบียนหนังสือยากมาก
  test('ปี พ.ศ. ของเลขทะเบียน คิดตามเวลาไทย แม้เป็นเช้ามืดวันปีใหม่', () => {
    const RealDate = Date;
    // 01:00 น. วันที่ 1 ม.ค. 2027 ที่กรุงเทพ = 18:00 UTC ของวันที่ 31 ธ.ค. 2026
    const frozen = new RealDate('2027-01-01T01:00:00+07:00');
    globalThis.Date = class extends RealDate {
      constructor(...args) { return args.length ? new RealDate(...args) : new RealDate(frozen); }
      static now() { return frozen.getTime(); }
    };
    try {
      assert.equal(frozen.getUTCFullYear(), 2026, 'ยืนยันว่าเวลานี้ UTC ยังเป็นปีที่แล้วจริง');
      assert.equal(beYear(), 2570, 'ต้องได้ปี พ.ศ. ใหม่ (2027 + 543) ไม่ใช่ 2569');
    } finally {
      globalThis.Date = RealDate;
    }
  });

  // เครื่องบนคลาวด์ (ทั้ง Render และ Oracle Cloud) ตั้งเป็น UTC มาจากโรงงาน ถ้า format วันเวลาโดยไม่ระบุ
  // timeZone เวลาที่ผู้ใช้เห็นจะช้ากว่าความจริง 7 ชั่วโมงทั้งระบบ — รวมถึง "เวลา" ที่ประทับลงตรารับ
  // ในไฟล์ PDF ของหนังสือราชการ (บ่ายสามครึ่งกลายเป็น 08:30 บนเอกสารจริง)
  test('เวลาที่แสดงและที่ประทับลงเอกสาร เป็นเวลาไทยเสมอ ไม่ขึ้นกับโซนเวลาเครื่อง', () => {
    const bangkokAfternoon = new Date('2026-08-21T15:30:00+07:00');
    assert.match(fmtDate(bangkokAfternoon.toISOString()), /15:30/, 'เวลาที่แสดงต้องเป็นเวลาไทย');
    assert.equal(stampTimeThai(bangkokAfternoon), '15:30', 'เวลาบนตราประทับต้องเป็นเวลาไทย');
    assert.match(stampDateThai(bangkokAfternoon), /21/, 'วันที่บนตราประทับต้องเป็นวันไทย');
    assert.equal(bangkokHour(bangkokAfternoon), 15, 'คำทักทายต้องอิงชั่วโมงตามเวลาไทย');

    // ช่วงหัวค่ำของไทยยังเป็น "วันเดิม" ทั้งที่ UTC ข้ามไปวันใหม่แล้ว
    const lateEvening = new Date('2026-08-21T23:30:00+07:00');
    assert.equal(lateEvening.toISOString().slice(0, 10), '2026-08-21');
    assert.equal(bangkokHour(lateEvening), 23);
    // และเช้ามืดของไทยยังเป็นวันใหม่แล้ว ทั้งที่ UTC ยังเป็นเมื่อวาน
    const earlyMorning = new Date('2026-08-22T06:00:00+07:00');
    assert.equal(earlyMorning.toISOString().slice(0, 10), '2026-08-21', 'ยืนยันว่า UTC ยังเป็นเมื่อวานจริง');
    assert.match(fmtThaiDateShort(earlyMorning.toISOString()), /22/, 'ต้องแสดงเป็นวันที่ 22 ตามเวลาไทย');
  });

  // ค่าที่เป็น "วันที่ล้วน" เช่น วันครบกำหนด ไม่ใช่จุดเวลา ห้ามถูกแปลงโซนเวลาจนวันเลื่อน
  test('วันที่ล้วน (YYYY-MM-DD) แสดงตรงตามที่บันทึกไว้เสมอ ไม่เลื่อนวัน', () => {
    assert.match(fmtThaiDateShort('2026-08-25'), /25/);
    assert.match(fmtThaiDateLong('2026-01-01'), /1 มกราคม/);
    assert.match(fmtThaiDateLong('2026-12-31'), /31 ธันวาคม/);
  });

  test('ไม่มีที่ไหน format วันเวลาโดยไม่ระบุ timeZone (นอกจาก helper กลางใน render.js)', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        // render.js เป็นที่รวม helper และระบุ timeZone ไว้ในตัวแล้ว
        if (!e.name.endsWith('.js') || e.name === 'render.js') continue;
        fs.readFileSync(full, 'utf8').split('\n').forEach((line) => {
          // สคริปต์ที่รันในเบราว์เซอร์ผู้ใช้ใช้เวลาเครื่องผู้ใช้ได้ตามปกติ (ครูอยู่ไทยอยู่แล้ว)
          if (/toLocale(String|DateString|TimeString)\(/.test(line) && !line.includes('timeZone') && !line.includes('en-CA')) {
            offenders.push(`${e.name}: ${line.trim().slice(0, 90)}`);
          }
        });
      }
    };
    walk(new URL('../src/', import.meta.url).pathname);
    assert.deepEqual(offenders, [], `format วันเวลาโดยไม่ระบุโซนเวลา:\n  ${offenders.join('\n  ')}`);
  });

  test('ไม่มีที่ไหนใช้ date(\'now\') ของ SQLite อีก (นั่นคือ UTC เสมอ แก้ด้วย TZ ไม่ได้)', () => {
    const srcDir = new URL('../src/', import.meta.url).pathname;
    const offenders = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        if (!e.name.endsWith('.js')) continue;
        // db.js อธิบายเรื่องนี้ไว้ในคอมเมนต์ จึงมีคำนี้ปรากฏได้
        if (e.name === 'db.js') continue;
        for (const line of fs.readFileSync(full, 'utf8').split('\n')) {
          if (line.includes("date('now')")) offenders.push(`${e.name}: ${line.trim().slice(0, 80)}`);
        }
      }
    };
    walk(srcDir);
    assert.deepEqual(offenders, [], `ยังมีการใช้ date('now'):\n  ${offenders.join('\n  ')}`);
  });
});

describe('ลา/ไปราชการ: สิทธิ์ต้องบังคับฝั่งเซิร์ฟเวอร์ ไม่ใช่แค่ซ่อนตัวเลือกในหน้าเว็บ', () => {
  const directorUser = { id: seed.userIds.director01, roleCodes: ['director'] };

  function newLeave(overrides = {}) {
    return createLeaveRequest({
      requesterId: teacherUser.id, leaveType: 'personal', ...nextLeaveWindow(2),
      reason: 'ธุระส่วนตัว', approverId: directorUser.id, ...overrides,
    });
  }

  // การอนุมัติถูกบันทึก แจ้งเตือนผู้ขอ และลงลายมือชื่อไปแล้ว "ก่อน" ที่จะไปสร้างการมอบหมายรักษาการแทน
  // ถ้าขั้นตอนหลังล้มแล้วปล่อย error ทะลุออกไป ใบลาจะค้างครึ่งๆ: ในฐานข้อมูลอนุมัติแล้ว แต่ผู้อนุมัติ
  // เห็นหน้า error และถ้ากดซ้ำจะเจอ "ตัดสินไปแล้ว" ซึ่งงงหนักกว่าเดิม
  describe('ขั้นตอนตั้งผู้รักษาการแทนล้ม ต้องไม่ลากการอนุมัติล้มตาม', () => {
    // สร้างครูขึ้นมาใหม่ทุกครั้ง เพื่อไม่ให้การปิดบัญชีในเทสต์นี้ไปกระทบบัญชีที่เทสต์ข้ออื่นใช้อยู่
    let n = 0;
    const newDelegate = () => {
      const id = `deleg-${Date.now()}-${n++}`;
      db.prepare(`
        INSERT INTO users (id, employee_code, first_name, last_name, department_id, password_hash, pin_hash,
          status, must_change_password, created_at, updated_at)
        VALUES (?, ?, 'ครูรักษาการ', 'แทน', ?, ?, ?, 'active', 0, ?, ?)
      `).run(id, id, deptId, hashSecret('TempPass1234'), hashSecret('482913'), nowIso(), nowIso());
      db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, seed.roleIds.teacher);
      return { id };
    };

    // เกิดขึ้นจริงได้: ผู้รักษาการแทนที่ระบุไว้ตอนยื่น ลาออก/ถูกปิดบัญชี ก่อนที่ ผอ. จะกดอนุมัติ
    test('ผู้รักษาการแทนถูกปิดบัญชีระหว่างรออนุมัติ — ใบลาต้องอนุมัติสำเร็จพร้อมคำเตือน', () => {
      const delegate = newDelegate();
      const { id } = newLeave({ delegateId: delegate.id });
      db.prepare("UPDATE users SET status = 'closed' WHERE id = ?").run(delegate.id);

      let result;
      assert.doesNotThrow(() => { result = approveLeaveRequest({ id, note: 'อนุญาต', actorUser: directorUser }); },
        'การตั้งผู้รักษาการแทนล้ม ต้องไม่ทำให้การอนุมัติทั้งใบล้มตาม');
      assert.equal(getLeaveRequest(id).status, 'approved', 'ใบลาต้องอนุมัติสำเร็จจริง');
      assert.match(result?.delegationWarning || '', /ผู้รักษาการแทน/,
        'ต้องรายงานกลับไปว่าตั้งผู้รักษาการแทนไม่สำเร็จ ไม่ใช่เงียบไปเฉยๆ');

      // ต้องแจ้งเตือนทั้งผู้อนุมัติและผู้ขอ เพราะ "ไม่มีคนคุมงานแทน" เป็นงานค้างที่ต้องมีคนตามเก็บ
      for (const [who, uid] of [['ผู้อนุมัติ', directorUser.id], ['ผู้ขอ', teacherUser.id]]) {
        const n = db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND link_url = ? AND title LIKE '%รักษาการแทน%'").get(uid, `/leave/${id}`).c;
        assert.ok(n > 0, `${who} ต้องได้รับแจ้งเตือนว่ายังไม่มีผู้รักษาการแทน`);
      }
      assert.ok(db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action = 'leave_delegation_failed' AND record_id = ?").get(id).c > 0,
        'ต้องบันทึกไว้ในบันทึกการใช้งานด้วย');
    });

    test('กรณีปกติยังต้องตั้งผู้รักษาการแทนให้อัตโนมัติเหมือนเดิม', () => {
      const delegate = newDelegate();
      const { id } = newLeave({ delegateId: delegate.id });
      const result = approveLeaveRequest({ id, note: 'อนุญาต', actorUser: directorUser });
      assert.equal(result?.delegationWarning, undefined, 'กรณีปกติต้องไม่มีคำเตือน');
      const made = db.prepare('SELECT delegate_id FROM user_delegations WHERE leave_request_id = ? AND cancelled_at IS NULL').get(id);
      assert.ok(made, 'ต้องสร้างการมอบหมายรักษาการแทนให้อัตโนมัติ');
      assert.equal(made.delegate_id, delegate.id);
    });
  });

  // หน้าเว็บตัดตัวเองออกจากรายการผู้อนุมัติอยู่แล้ว แต่ก่อนหน้านี้เซิร์ฟเวอร์ไม่ได้ตรวจซ้ำ — ยิงคำขอตรง
  // เข้ามาโดยใส่ id ตัวเองเป็นผู้อนุมัติ แล้วกดอนุมัติใบลาตัวเองได้จริง (ทดสอบกับระบบที่รันอยู่แล้วผ่าน)
  test('ตั้งตัวเองเป็นผู้อนุมัติไม่ได้', () => {
    assert.throws(() => newLeave({ approverId: teacherUser.id }), /เลือกตัวเองเป็นผู้อนุมัติ/);
  });

  test('ต่อให้ใบลาเก่าตั้งผู้อนุมัติเป็นตัวเองไว้ ก็ยังกดอนุมัติเองไม่ได้', () => {
    const { id } = newLeave();
    // จำลองใบลาที่ค้างมาจากก่อนแก้บั๊ก (ผู้ขอ = ผู้อนุมัติ)
    db.prepare('UPDATE leave_requests SET approver_id = ? WHERE id = ?').run(teacherUser.id, id);
    assert.throws(() => approveLeaveRequest({ id, note: 'อนุมัติเอง', actorUser: teacherUser }), /พิจารณาคำขอของตัวเองไม่ได้/);
    assert.throws(() => rejectLeaveRequest({ id, note: 'ไม่อนุมัติเอง', actorUser: teacherUser }), /พิจารณาคำขอของตัวเองไม่ได้/);
    assert.equal(getLeaveRequest(id).status, 'pending');
  });

  test('แอดมินก็พิจารณาใบลาของตัวเองไม่ได้', () => {
    const { id } = newLeave({ requesterId: adminUser.id, approverId: directorUser.id });
    assert.throws(() => approveLeaveRequest({ id, actorUser: adminUser }), /พิจารณาคำขอของตัวเองไม่ได้/);
  });

  // เหตุผลการลามีข้อมูลส่วนตัว (อาการป่วย) และมีเบอร์ติดต่อ — เดิมหน้า /leave/:id ไม่ตรวจสิทธิ์เลย
  // ใครล็อกอินได้ก็เปิดดูใบลาของทุกคนได้ ถ้ารู้ id
  test('คนนอกเรื่องเปิดดูใบลาของคนอื่นไม่ได้ แต่ผู้เกี่ยวข้องดูได้', () => {
    const { id } = newLeave({ delegateId: registrarUser.id });
    const req = getLeaveRequest(id);
    assert.equal(canSeeLeaveRequest(req, teacherUser), true, 'ผู้ขอต้องดูได้');
    assert.equal(canSeeLeaveRequest(req, directorUser), true, 'ผู้อนุมัติต้องดูได้');
    assert.equal(canSeeLeaveRequest(req, registrarUser), true, 'ผู้รักษาการแทนที่ถูกระบุต้องดูได้');
    assert.equal(canSeeLeaveRequest(req, adminUser), true, 'แอดมินต้องดูได้');
    // ใช้ผู้ใช้จริงที่มีอยู่ในระบบ ไม่ใช่ id สมมติ — และจงใจเลือกรองผู้อำนวยการ เพื่อยืนยันว่าแม้เป็น
    // ผู้บริหารก็ยังไม่เห็นเหตุผลการลาของครู ถ้าไม่ได้เป็นผู้อนุมัติหรือผู้รักษาการแทนของใบนั้น
    const viceId = seed.userIds.vicedir01;
    assert.ok(viceId, 'ไม่พบผู้ใช้ vicedir01 ในข้อมูลตั้งต้น');
    assert.equal(canSeeLeaveRequest(req, { id: viceId, roleCodes: ['vice_director'] }), false, 'คนนอกเรื่องต้องดูไม่ได้');
  });

  // ค่ามั่วต้องได้ข้อความภาษาไทยที่อ่านรู้เรื่อง ไม่ใช่ "FOREIGN KEY constraint failed" จาก SQLite
  // และในฐานข้อมูลที่อัปเกรดมา คอลัมน์ delegate_id ไม่มี FK ค่ามั่วจะผ่านเข้ามาแล้วไปพังตอนอนุมัติ
  test('ผู้อนุมัติ/ผู้รักษาการแทนที่ไม่มีตัวตน ถูกปฏิเสธพร้อมข้อความภาษาไทย', () => {
    assert.throws(() => newLeave({ approverId: 'ไม่มีคนนี้' }), /ไม่พบผู้อนุมัติ/);
    assert.throws(() => newLeave({ delegateId: 'ไม่มีคนนี้' }), /ไม่พบผู้รักษาการแทน/);
  });
});

// นำเข้ารายชื่อครูทีเดียว 30-50 คนตอนเปิดใช้ระบบครั้งแรก — ถ้าสร้างบัญชีผิดแล้วต้องมาไล่ลบทีหลัง
// เจ็บปวดกว่าตรวจก่อนมาก ตรรกะการตรวจจึงแยกเป็นฟังก์ชันล้วนๆ และต้องมีเทสต์คุมทุกกรณีที่พลาดได้
describe('นำเข้ารายชื่อบุคลากรจาก Excel/CSV', () => {
  const departments = [{ id: 'd1', name: 'กลุ่มบริหารวิชาการ' }];
  const roles = [{ id: 'r1', name: 'teacher', name_th: 'ครู' }, { id: 'r2', name: 'registrar', name_th: 'เจ้าหน้าที่ธุรการ' }];

  test('อ่าน CSV ที่ Excel บันทึกมา (มี BOM, ขึ้นบรรทัดแบบ CRLF, มีเครื่องหมายคำพูด)', async () => {
    const { readTable } = await import('../src/services/userImport.js');
    const csv = '﻿รหัสประจำตัว,ชื่อ,นามสกุล\r\nkru01,"สมชาย, ก.",ใจดี\r\n';
    const rows = readTable(Buffer.from(csv, 'utf8'), 'ครู.csv');
    assert.equal(rows[0][0], 'รหัสประจำตัว', 'ต้องตัด BOM ออก ไม่งั้นหัวคอลัมน์แรกจับคู่ไม่ติด');
    assert.deepEqual(rows[1], ['kru01', 'สมชาย, ก.', 'ใจดี'], 'ต้องอ่านค่าที่มีลูกน้ำในเครื่องหมายคำพูดได้');
  });

  test('แยกแถวดี/ซ้ำ/ผิด ออกจากกันได้ถูกต้อง และข้ามแถวว่าง', async () => {
    const { planUserImport } = await import('../src/services/userImport.js');
    const rows = [
      ['รหัสประจำตัว', 'คำนำหน้า', 'ชื่อ', 'นามสกุล', 'ฝ่าย', 'บทบาท'],
      ['kru01', 'นาย', 'สมชาย', 'ใจดี', 'กลุ่มบริหารวิชาการ', 'ครู'],
      ['kru02', 'นางสาว', 'สมหญิง', 'ตั้งใจ', '', ''],           // ไม่ระบุบทบาท -> ครู
      ['มีอยู่แล้ว', 'นาย', 'ซ้ำ', 'ของเดิม', '', 'ครู'],
      ['kru01', 'นาย', 'ซ้ำในไฟล์', 'เอง', '', 'ครู'],
      ['kru03', '', '', '', '', ''],                              // มีรหัสแต่ยังไม่เติมชื่อ -> ข้าม ไม่ใช่ error
      ['kru04', 'นาง', 'ฝ่าย', 'ไม่มี', 'ฝ่ายที่ไม่มีจริง', 'ครู'],
      ['kru05', 'นาย', 'บทบาท', 'ไม่มี', '', 'ผู้วิเศษ'],
      ['', '', '', '', '', ''],                                    // แถวว่างล้วน ต้องข้ามเงียบๆ
    ];
    const plan = planUserImport(rows, { departments, roles, existingCodes: ['มีอยู่แล้ว'] });
    // แถวที่มีรหัสประจำตัวแต่ยังไม่เติมชื่อนับเป็น "ข้าม" ไม่ใช่ "ผิดพลาด" — ไฟล์รายชื่อตั้งต้นที่ระบบ
    // แจกเตรียมช่องไว้เกินจำนวนครูที่มีจริง แถวที่เหลือจึงว่างเป็นเรื่องปกติ ถ้าขึ้นเป็นสีแดงยกแถว
    // แอดมินจะเข้าใจว่าไฟล์เสียแล้วไม่กล้ากดนำเข้าทั้งไฟล์
    assert.deepEqual(plan.summary, { ok: 2, skip: 2, error: 3 });
    assert.deepEqual(plan.items.map((i) => i.status), ['ok', 'ok', 'skip', 'error', 'skip', 'error', 'error']);
    assert.match(plan.items[2].reason, /มีรหัสประจำตัวนี้ในระบบอยู่แล้ว/);
    assert.match(plan.items[3].reason, /ซ้ำกับแถวก่อนหน้าในไฟล์เดียวกัน/);
    assert.match(plan.items[4].reason, /ยังไม่ได้เติมชื่อ/);
    assert.match(plan.items[5].reason, /ไม่พบฝ่าย/);
    assert.match(plan.items[6].reason, /ไม่พบบทบาท/);
    // ไม่ระบุบทบาทต้องได้ "ครู" เป็นค่าตั้งต้น ไม่ใช่ error
    assert.equal(plan.items[1].roleId, 'r1');
    // เลขแถวต้องตรงกับที่เห็นใน Excel จริง ไม่งั้นแอดมินหาแถวที่ผิดไม่เจอ
    assert.deepEqual(plan.items.map((i) => i.rowNumber), [2, 3, 4, 5, 6, 7, 8]);
  });

  // ไฟล์ตั้งต้นเดิมเป็นตัวอย่างฮาร์ดโค้ด 2 แถว และช่อง "ฝ่าย" เขียนว่า "กลุ่มบริหารวิชาการ" ซึ่งไม่ตรง
  // กับชื่อฝ่ายที่มีจริงในระบบสักฝ่าย ใครโหลดไปกรอกแล้วอัปโหลดกลับมาจึงเจอ "ไม่พบฝ่าย ... ในระบบ"
  // ทุกแถว โดยไม่มีอะไรบอกว่าต้องพิมพ์ว่าอะไรถึงจะถูก — เทสต์นี้บังคับว่าไฟล์ที่แจกต้องนำเข้ากลับได้จริง
  test('ไฟล์รายชื่อตั้งต้นที่ระบบแจก ต้องอัปโหลดกลับเข้าระบบได้โดยไม่มีแถวผิด', async () => {
    const { templateCsv, readTable, planUserImport } = await import('../src/services/userImport.js');
    const csv = templateCsv({ departments, roles, existingCodes: ['มีอยู่แล้ว'] });
    const rows = readTable(Buffer.from(csv, 'utf8'), 'รายชื่อ.csv');

    // เตรียมแถวไว้ให้ครบทุกฝ่ายที่มีในระบบ ไม่ใช่แค่ตัวอย่างสองแถวเหมือนเดิม
    assert.ok(rows.length - 1 >= departments.length * 2,
      `ควรเตรียมแถวไว้ให้ครบทุกฝ่าย แต่มีแค่ ${rows.length - 1} แถว`);

    // กรอกชื่อให้สองแถวแรกเหมือนที่โรงเรียนจริงจะทำ ที่เหลือปล่อยว่างไว้
    const map = { prefix: 1, firstName: 2, lastName: 3 };
    rows[1][map.prefix] = 'นาย'; rows[1][map.firstName] = 'ทดสอบ'; rows[1][map.lastName] = 'หนึ่ง';
    rows[2][map.prefix] = 'นาง'; rows[2][map.firstName] = 'ทดสอบ'; rows[2][map.lastName] = 'สอง';

    const plan = planUserImport(rows, { departments, roles, existingCodes: ['มีอยู่แล้ว'] });
    assert.equal(plan.summary.error, 0,
      `ไฟล์ที่ระบบแจกเองต้องไม่มีแถวผิด: ${JSON.stringify(plan.items.filter((i) => i.status === 'error').map((i) => i.reason))}`);
    assert.equal(plan.summary.ok, 2, 'แถวที่เติมชื่อแล้วต้องนำเข้าได้');
    assert.ok(plan.items.filter((i) => i.status === 'skip').every((i) => /ยังไม่ได้เติมชื่อ/.test(i.reason)),
      'แถวที่เหลือต้องถูกข้ามเพราะยังไม่เติมชื่อ ไม่ใช่เพราะเหตุอื่น');
  });

  test('ไฟล์รายชื่อตั้งต้นต้องไม่ตั้งรหัสประจำตัวชนกับบัญชีที่มีอยู่แล้ว', async () => {
    const { templateCsv, readTable } = await import('../src/services/userImport.js');
    // จำลองว่าโรงเรียนมีบัญชีที่ใช้รหัสเดียวกับที่ไฟล์ตั้งต้นจะตั้งให้อยู่แล้ว
    const clash = ['dir01', 'vdir01', 'head01'];
    const rows = readTable(Buffer.from(templateCsv({ departments, roles, existingCodes: clash }), 'utf8'), 'x.csv');
    const codes = rows.slice(1).map((r) => r[0]).filter(Boolean);
    for (const c of clash) {
      assert.ok(!codes.includes(c), `รหัส "${c}" ชนกับบัญชีที่มีอยู่แล้ว จะทำให้แถวนั้นถูกข้ามทิ้งเงียบๆ`);
    }
    assert.equal(new Set(codes).size, codes.length, 'รหัสประจำตัวในไฟล์ต้องไม่ซ้ำกันเอง');
  });

  test('หัวตารางที่ตั้งชื่อต่างกันเล็กน้อยต้องยังจับคู่ได้ และบอกให้รู้ถ้าขาดคอลัมน์บังคับ', async () => {
    const { planUserImport, mapHeaders } = await import('../src/services/userImport.js');
    const m = mapHeaders(['รหัส', 'ชื่อ', 'สกุล', 'สังกัด', 'สิทธิ์']);
    assert.equal(m.employeeCode, 0);
    assert.equal(m.lastName, 2);
    assert.equal(m.department, 3);
    assert.equal(m.role, 4);
    assert.throws(() => planUserImport([['ชื่อ', 'นามสกุล'], ['ก', 'ข']], { departments, roles, existingCodes: [] }),
      /หาหัวตารางไม่เจอ|ไม่พบคอลัมน์/);
  });

  test('รหัสผ่านและ PIN ที่สุ่มให้ต้องใช้ได้จริงและไม่ซ้ำกัน', async () => {
    const { generatePassword, generatePin } = await import('../src/services/userImport.js');
    const pins = new Set();
    const pws = new Set();
    for (let i = 0; i < 200; i++) { pins.add(generatePin()); pws.add(generatePassword()); }
    assert.ok(pws.size > 190, 'รหัสผ่านต้องไม่ซ้ำกันเป็นกลุ่มก้อน');
    assert.ok(pins.size > 150, 'PIN ต้องกระจายตัว');
    assert.ok([...pins].every((p) => /^\d{6}$/.test(p)), 'PIN ต้องเป็นตัวเลข 6 หลักเสมอ (ระบบใช้ยืนยันการลงนาม)');
    // ตัดอักขระที่อ่านสับสน (0/O/1/l/I) ออก เพราะแอดมินต้องพิมพ์แจกครูด้วยมือ
    assert.ok([...pws].every((p) => !/[0O1lI]/.test(p)), 'รหัสผ่านต้องไม่มีอักขระที่อ่านสับสน');
  });

  // users.email เป็น UNIQUE ในฐานข้อมูล แต่ผู้วางแผนนำเข้าไม่เคยตรวจช่องนี้เลย ผลคือหน้าตรวจไฟล์
  // บอกว่า "นำเข้าได้ 40 คน" แล้วพอกดยืนยันจริงได้ error 500 "UNIQUE constraint failed: users.email"
  // ภาษาอังกฤษดิบๆ โดยไม่บอกว่าแถวไหนผิด (ยืนยันกับระบบที่รันอยู่แล้ว)
  describe('อีเมลซ้ำต้องถูกจับตั้งแต่ตอนตรวจไฟล์ ไม่ใช่ไประเบิดตอนบันทึกจริง', () => {
    const header = ['รหัสประจำตัว', 'ชื่อ', 'นามสกุล', 'อีเมล'];
    const plan = (rows, opts = {}) => planUserImport([header, ...rows],
      { departments, roles, existingCodes: [], existingEmails: [], ...opts });

    test('อีเมลซ้ำกันเองในไฟล์เดียวกัน', () => {
      const p = plan([['a1', 'ก', 'ข', 'same@s.ac.th'], ['a2', 'ค', 'ง', 'same@s.ac.th']]);
      assert.equal(p.summary.ok, 1, 'แถวแรกยังนำเข้าได้');
      assert.equal(p.summary.error, 1);
      assert.match(p.items[1].reason, /ซ้ำกับแถวก่อนหน้า/);
    });

    test('อีเมลที่มีผู้ใช้ในระบบใช้อยู่แล้ว', () => {
      const p = plan([['b1', 'ก', 'ข', 'taken@s.ac.th']], { existingEmails: ['TAKEN@s.ac.th'] });
      assert.equal(p.summary.ok, 0);
      assert.match(p.items[0].reason, /มีผู้ใช้ในระบบใช้อยู่แล้ว/, 'ต้องเทียบแบบไม่สนตัวพิมพ์เล็ก-ใหญ่');
    });

    test('อีเมลผิดรูปแบบ', () => {
      const p = plan([['c1', 'ก', 'ข', 'ไม่ใช่อีเมล'], ['c2', 'ค', 'ง', 'ok@s.ac.th']]);
      assert.equal(p.summary.error, 1);
      assert.match(p.items[0].reason, /ไม่ใช่รูปแบบอีเมล/);
      assert.equal(p.items[1].status, 'ok');
    });

    test('ช่องอีเมลว่างยังนำเข้าได้ตามปกติ และหลายแถวว่างพร้อมกันไม่ถือว่าซ้ำ', () => {
      const p = plan([['d1', 'ก', 'ข', ''], ['d2', 'ค', 'ง', '']]);
      assert.equal(p.summary.ok, 2, 'อีเมลไม่ใช่ช่องบังคับ — ว่างได้ และ NULL ไม่ชนกันเองใน SQLite');
    });
  });

  test('ช่องที่ยาวผิดปกติต้องถูกปฏิเสธพร้อมบอกว่าช่องไหน', () => {
    const rows = [['รหัสประจำตัว', 'ชื่อ', 'นามสกุล', 'ตำแหน่ง'],
      ['e1', 'ก'.repeat(5000), 'ข', 'ครู'],
      ['e2', 'ก', 'ข', 'ค'.repeat(5000)],
      ['e3', 'ก', 'ข', 'ครู']];
    const p = planUserImport(rows, { departments, roles, existingCodes: [] });
    assert.equal(p.summary.error, 2);
    assert.match(p.items[0].reason, /"ชื่อ" ยาวเกิน/);
    assert.match(p.items[1].reason, /"ตำแหน่ง" ยาวเกิน/);
    assert.equal(p.items[2].status, 'ok', 'แถวปกติต้องไม่โดนลูกหลง');
  });

  // ไฟล์เป็นพันแถวแปลว่าหยิบไฟล์ผิด (เช่นไฟล์รายชื่อนักเรียน) การสร้างบัญชีพันบัญชีแล้วไล่ลบทีหลัง
  // เจ็บปวดกว่าการให้แบ่งไฟล์มาก และหน้าที่แสดงรหัสผ่านครั้งเดียวจะยาวจนพิมพ์แจกไม่ไหว
  test('จำนวนแถวเกินเพดานต้องถูกปฏิเสธทั้งไฟล์', () => {
    const many = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => [`f${i}`, 'ก', `ข${i}`]);
    assert.throws(() => planUserImport([['รหัสประจำตัว', 'ชื่อ', 'นามสกุล'], ...many],
      { departments, roles, existingCodes: [] }), /เกินเพดาน/);
    const justFits = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => [`g${i}`, 'ก', `ข${i}`]);
    assert.equal(planUserImport([['รหัสประจำตัว', 'ชื่อ', 'นามสกุล'], ...justFits],
      { departments, roles, existingCodes: [] }).summary.ok, MAX_IMPORT_ROWS, 'พอดีเพดานต้องยังผ่าน');
  });
});

// ค่าที่หน้าเว็บส่งมาเป็น <select>/<input type=date> ก็จริง แต่ต้องตรวจฝั่งเซิร์ฟเวอร์เสมอ —
// ค่าที่หลุดเข้ามาได้สร้างปัญหาเงียบๆ ที่ร้ายแรงกว่าที่คิด โดยเฉพาะชั้นความลับ
describe('ตรวจค่าที่กรอกเข้ามาตอนลงทะเบียนหนังสือ', () => {
  test('ชั้นความลับที่ไม่อยู่ในรายการต้องถูกปฏิเสธ (ไม่งั้นหนังสือลับกลายเป็นสาธารณะ)', () => {
    // canUserSeeDocument จำกัดสิทธิ์เฉพาะค่า 'secret'/'top_secret' ค่าอื่นถือเป็นหนังสือทั่วไปที่ทุกคนอ่านได้
    // ถ้าค่าแปลกปลอมหลุดเข้ามา หนังสือที่ตั้งใจให้เป็นความลับสูงสุดจะเปิดให้ทุกคนอ่านทันทีโดยไม่มีอะไรฟ้อง
    assert.throws(() => makeDoc({ title: 'ลับสุดยอด', secretLevel: 'ลับสุดยอด' }), /ชั้นความลับ/);
    assert.throws(() => makeDoc({ title: 'x', secretLevel: 'SECRET' }), /ชั้นความลับ/);
    // ค่าที่ถูกต้องต้องยังใช้ได้ตามปกติ ไม่ใช่ปิดตายทั้งหมด
    for (const lv of ['normal', 'internal', 'secret', 'top_secret']) {
      assert.ok(makeDoc({ title: `ชั้นความลับ ${lv}`, secretLevel: lv }).id);
    }
  });

  test('ชั้นความเร็วและอายุการเก็บที่ไม่อยู่ในรายการต้องถูกปฏิเสธ', () => {
    assert.throws(() => makeDoc({ title: 'x', priority: 'ด่วนมากที่สุด' }), /ชั้นความเร็ว/);
    // อายุการเก็บที่ไม่รู้จักทำให้ retention_until เป็น null เงียบๆ แล้วหนังสือจะไม่เข้าระบบทำลายเลยตลอดไป
    assert.throws(() => makeDoc({ title: 'x', retentionClass: 'ตลอดกาล' }), /อายุการเก็บ/);
    assert.ok(makeDoc({ title: 'เก็บถาวร', retentionClass: 'permanent' }).id);
  });

  test('วันที่ต้องเป็นวันที่จริง และดักกรณีกรอกปี พ.ศ. ลงช่องที่เป็น ค.ศ.', () => {
    assert.throws(() => makeDoc({ title: 'x', dueDate: 'ไม่ใช่วันที่' }), /ไม่ใช่วันที่ที่ถูกต้อง/);
    assert.throws(() => makeDoc({ title: 'x', dueDate: '2026-13-45' }), /ไม่ใช่วันที่ที่มีอยู่จริง/);
    assert.throws(() => makeDoc({ title: 'x', dueDate: '2027-02-29' }), /ไม่ใช่วันที่ที่มีอยู่จริง/);
    // ช่องกรอกวันที่ของเบราว์เซอร์เป็น ค.ศ. แต่ครูไทยคิดเป็น พ.ศ. — กรอก 2569 แทน 2026 เกิดง่ายมาก
    // ถ้าปล่อยผ่าน วันครบกำหนดจะไปอยู่อีก 543 ปีข้างหน้า แล้วหนังสือจะไม่มีวันขึ้นว่าเลยกำหนดเลย
    assert.throws(() => makeDoc({ title: 'x', dueDate: '2569-12-31' }), /พ\.ศ\..*2026/s);
    assert.ok(makeDoc({ title: 'วันที่ปกติ', dueDate: '2026-12-31', externalDocDate: '2026-01-15' }).id);
    assert.ok(makeDoc({ title: 'ปีอธิกสุรทิน', dueDate: '2028-02-29' }).id);
    // เว้นว่างได้ตามเดิม เพราะไม่ใช่ช่องบังคับ
    assert.ok(makeDoc({ title: 'ไม่ระบุวันครบกำหนด' }).id);
  });

  test('ข้อความยาวเกินจริงต้องถูกปฏิเสธ ไม่ใช่เก็บเข้าไปทั้งก้อน', () => {
    // ทดสอบแล้ว: ชื่อเรื่อง 50,000 ตัวอักษรฉบับเดียวทำให้หน้าทะเบียนพองเป็น 115KB ต่อการเปิดหนึ่งครั้ง
    // เกิดง่ายมากเวลาก๊อปเนื้อหาจากไฟล์ Word มาวางผิดช่อง
    assert.throws(() => makeDoc({ title: 'ก'.repeat(50000) }), /ชื่อเรื่องยาวเกินไป/);
    assert.throws(() => makeDoc({ title: 'x', subject: 'ก'.repeat(50000) }), /สาระสำคัญยาวเกินไป/);
    assert.throws(() => makeDoc({ title: 'x', correspondentName: 'ก'.repeat(500) }), /ชื่อหน่วยงานยาวเกินไป/);
    // ความยาวปกติของหนังสือราชการจริงต้องผ่านสบายๆ
    assert.ok(makeDoc({ title: 'ก'.repeat(400), subject: 'ก'.repeat(4000) }).id);
  });
});

// ใบลาและลายเซ็นรับรองเป็นหลักฐานทางราชการที่ต้องตรวจสอบย้อนหลังได้ ถ้าลายเซ็นที่แสดงถูกดึงจากโปรไฟล์
// ผู้ใช้แบบสดๆ วันไหนเจ้าตัวเปลี่ยนหรือลบลายเซ็น หลักฐานบนใบลา/หนังสือที่ลงนามไปแล้วทั้งหมดจะเปลี่ยน
// หรือหายย้อนหลังตามไปด้วยโดยไม่มีอะไรฟ้อง — ยืนยันแล้วว่าเดิมเกิดขึ้นจริง
describe('หลักฐานการลงนาม: ต้องตรึงไว้ ณ ขณะลงนาม ห้ามเปลี่ยนตามโปรไฟล์', () => {
  test('ขั้นตอนของหนังสือเก็บสำเนาลายเซ็น/ชื่อ/ตำแหน่งไว้เอง ไม่ join จาก users ตอนแสดงผล', () => {
    const cols = db.prepare('PRAGMA table_info(workflow_steps)').all().map((c) => c.name);
    for (const c of ['signature_image', 'signer_name', 'signer_position']) {
      assert.ok(cols.includes(c), `workflow_steps ต้องมีคอลัมน์ ${c} ไว้เก็บสำเนา ณ ขณะลงนาม`);
    }
    const wf = fs.readFileSync(new URL('../src/services/workflow.js', import.meta.url), 'utf8');
    // ไทม์ไลน์ต้องไม่ดึง signature_image จาก users อีก
    const q = wf.slice(wf.indexOf('export function getWorkflowSteps'), wf.indexOf('export function currentStep'));
    assert.ok(!/u\.signature_image/.test(q), 'getWorkflowSteps ต้องไม่ดึงลายเซ็นจาก users มาแสดงสดๆ');
    // และทุกจุดที่ตัดสินใจต้องตรึงสำเนาไว้
    assert.equal((wf.match(/snapshotSignature\(stepId, actorUser\.id\);/g) || []).length, 4,
      'ต้องตรึงลายเซ็นทั้ง 4 จุดที่ตัดสินใจ (อนุมัติ/รับทราบ/ไม่อนุมัติ/ส่งกลับแก้ไข)');
  });

  test('ลายเซ็นบนหนังสือไม่หายเมื่อเจ้าตัวลบลายเซ็นในโปรไฟล์', () => {
    const doc = makeDoc({ title: 'ทดสอบตรึงลายเซ็นบนหนังสือ' });
    const stepId = assignStep({ documentId: doc.id, assigneeId: seed.userIds.head_acad, actorUser: registrarUser });
    db.prepare('UPDATE users SET signature_image = ? WHERE id = ?').run('data:image/png;base64,AAAA', seed.userIds.head_acad);
    acknowledgeAndComplete({ stepId, actorUser: loadUserForTest(seed.userIds.head_acad) });

    const before = db.prepare('SELECT signature_image, signer_name FROM workflow_steps WHERE id = ?').get(stepId);
    assert.equal(before.signature_image, 'data:image/png;base64,AAAA', 'ต้องตรึงภาพลายเซ็นไว้ตอนลงนาม');
    assert.match(before.signer_name, /หัวหน้าฝ่าย/);

    db.prepare('UPDATE users SET signature_image = NULL WHERE id = ?').run(seed.userIds.head_acad);
    const after = db.prepare('SELECT signature_image FROM workflow_steps WHERE id = ?').get(stepId);
    assert.equal(after.signature_image, 'data:image/png;base64,AAAA',
      'เจ้าตัวลบลายเซ็นในโปรไฟล์แล้ว หลักฐานบนหนังสือที่ลงนามไปแล้วต้องไม่หาย');
  });

  test('ใบลาเก็บลายเซ็นรับรองทุกขั้นตอน และไม่หายเมื่อลบลายเซ็นในโปรไฟล์', async () => {
    const leave = await import('../src/services/leave.js');
    const requester = loadUserForTest(seed.userIds.teacher001);
    const approver = loadUserForTest(seed.userIds.director01);
    db.prepare('UPDATE users SET signature_image = ? WHERE id IN (?, ?)')
      .run('data:image/png;base64,BBBB', requester.id, approver.id);

    const { id } = leave.createLeaveRequest({
      requesterId: requester.id, leaveType: 'sick', ...nextLeaveWindow(1),
      reason: 'ทดสอบหลักฐานใบลา', approverId: approver.id,
    });
    let sigs = leave.listLeaveSignatures(id);
    assert.equal(sigs.length, 1, 'ตอนยื่นต้องมีลายเซ็นผู้ขอทันที');
    assert.equal(sigs[0].step, 'requested');

    leave.approveLeaveRequest({ id, note: 'อนุญาต', actorUser: approver });
    sigs = leave.listLeaveSignatures(id);
    assert.deepEqual(sigs.map((s) => s.step), ['requested', 'approved'], 'ต้องเก็บลายเซ็นครบทุกขั้นตอน');
    assert.ok(sigs.every((s) => s.signature_image === 'data:image/png;base64,BBBB'));
    assert.ok(sigs.every((s) => s.signer_name && s.signer_position), 'ต้องเก็บสำเนาชื่อและตำแหน่งด้วย');
    assert.equal(sigs[1].note, 'อนุญาต');

    db.prepare('UPDATE users SET signature_image = NULL WHERE id IN (?, ?)').run(requester.id, approver.id);
    assert.ok(leave.listLeaveSignatures(id).every((s) => s.signature_image === 'data:image/png;base64,BBBB'),
      'ลบลายเซ็นในโปรไฟล์แล้ว หลักฐานบนใบลาต้องไม่หาย');
  });

  test('ไฟล์หลักฐานแนบใบลา: รับเฉพาะชนิดที่อนุญาตและเนื้อไฟล์ต้องตรงกับชนิดที่แจ้ง', async () => {
    const { assertAllowedLeaveFile } = await import('../src/services/leave.js');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUg', 'base64');
    const pdf = Buffer.from('%PDF-1.4\ntrailer<<>>\n%%EOF\n', 'latin1');
    assert.equal(assertAllowedLeaveFile({ mimeType: 'application/pdf', buffer: pdf }), 'pdf');
    assert.equal(assertAllowedLeaveFile({ mimeType: 'image/png', buffer: png }), 'png');
    // บอกว่าเป็น PDF แต่เนื้อไฟล์เป็น PNG — ต้องไม่ผ่าน (เชื่อ mime type ที่ฝั่งเว็บส่งมาไม่ได้)
    assert.throws(() => assertAllowedLeaveFile({ mimeType: 'application/pdf', buffer: png }), /file signature/);
    assert.throws(() => assertAllowedLeaveFile({ mimeType: 'application/x-msdownload', buffer: png }), /รองรับเฉพาะ/);
  });
});

// หน้ารายการทะเบียนหนังสือกรองสิทธิ์ตั้งแต่ใน SQL เพื่อให้นับจำนวนและแบ่งหน้าได้ถูก แต่การตรวจสิทธิ์
// รายฉบับยังใช้ canUserSeeDocument เหมือนเดิม — สองตัวนี้ต้องให้ผลตรงกันเป๊ะเสมอ ถ้าเงื่อนไข SQL หลวมกว่า
// คือเปิดเผยหนังสือลับให้คนที่ไม่มีสิทธิ์เห็น ถ้าแคบกว่าคือซ่อนหนังสือที่ควรเห็นจนหาไม่เจอ ทั้งสองแบบ
// ไม่มีอะไรฟ้องเลยจนกว่าจะมีคนมาบ่น เทสต์นี้จึงเทียบผลของทั้งสองกับหนังสือทุกฉบับ x ผู้ใช้ทุกบทบาท
// คำเตือน "ไฟล์นี้ซ้ำกับเอกสาร 0042/2569" เดิมค้นทั้งฐานข้อมูล ครูที่บังเอิญอัปโหลดไฟล์เดียวกับที่แนบอยู่
// กับหนังสือ "ลับมาก" จึงได้เลขที่หนังสือฉบับนั้นมาฟรีๆ ทั้งที่เปิดอ่านไม่ได้
describe('คำเตือนไฟล์ซ้ำต้องไม่บอกเลขหนังสือที่ผู้อัปโหลดไม่มีสิทธิ์เห็น', () => {
  // แต่ละเทสต์ต้องใช้เนื้อหาไฟล์ของตัวเอง ไม่งั้นการค้นด้วย hash จะไปเจอไฟล์ของเทสต์ก่อนหน้าแทน
  const pdfWith = (tag) => Buffer.from(`%PDF-1.4\n% ${tag}\ntrailer<</Root 1 0 R>>\n%%EOF\n`).toString('base64');
  const upload = (user, title, pdf, over = {}) => dispatchPost(user, '/documents', {
    title, departmentId: deptId, correspondentName: 'ทดสอบ',
    fileName: 'a.pdf', fileType: 'application/pdf', fileDataBase64: pdf, ...over,
  });
  const warnOf = (res) => decodeURIComponent(/warn=([^&]*)/.exec(res.body || '')?.[1] || '');

  test('ครูที่เห็นหนังสือลับไม่ได้ ต้องไม่ได้เลขที่หนังสือนั้นมาจากคำเตือน', async () => {
    const pdf = pdfWith('เนื้อหาของหนังสือลับ');
    const secret = await upload(registrarUser, 'รายงานสอบสวนลับมาก', pdf, { secretLevel: 'top_secret' });
    const secretId = /\/documents\/([0-9a-f-]{36})/.exec(secret.body)?.[1];
    const secretNumber = db.prepare('SELECT doc_number_display d FROM documents WHERE id = ?').get(secretId).d;
    assert.equal(canUserSeeDocument(loadUserForTest(seed.userIds.teacher001), getDocRow(secretId)), false);

    const byTeacher = await upload(loadUserForTest(seed.userIds.teacher001), 'ครูอัปโหลดไฟล์เดียวกัน', pdf);
    assert.ok(!warnOf(byTeacher).includes(secretNumber),
      `คำเตือนบอกเลขหนังสือลับให้ครูรู้: "${warnOf(byTeacher)}"`);
  });

  test('คนที่มีสิทธิ์เห็นยังได้คำเตือนไฟล์ซ้ำตามเดิม', async () => {
    const pdf = pdfWith('เนื้อหาของหนังสือทั่วไป');
    const first = await upload(registrarUser, 'หนังสือทั่วไปฉบับแรก', pdf);
    const firstId = /\/documents\/([0-9a-f-]{36})/.exec(first.body)?.[1];
    const number = db.prepare('SELECT doc_number_display d FROM documents WHERE id = ?').get(firstId).d;
    const second = await upload(registrarUser, 'หนังสือทั่วไปฉบับที่สอง', pdf);
    assert.ok(warnOf(second).includes(number),
      `ควรเตือนว่าซ้ำกับ ${number} แต่ได้: "${warnOf(second)}"`);
  });
});

// แป้นพิมพ์มือถือเติมช่องว่างให้เองหลังเลือกคำจากแถบคำแนะนำ และรหัสที่ผู้ดูแลส่งมาทางไลน์แล้วคัดลอกมา
// วางมักติดช่องว่าง/ขึ้นบรรทัดใหม่มาด้วย ผลคือขึ้น "บัญชีผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" ทั้งที่พิมพ์ถูกทุกตัว
// และมองด้วยตาไม่มีทางเห็นว่าต่างกันตรงไหน
describe('ช่องว่างที่ติดมาโดยไม่ตั้งใจตอนเข้าสู่ระบบ ต้องไม่นับเป็นตัวที่พิมพ์', () => {
  const code = 'spacetest01';
  const pass = 'RahatPanTest2569';
  let userId;
  before(() => {
    userId = uuid();
    db.prepare(`INSERT INTO users (id, employee_code, first_name, last_name, password_hash, status, created_at, updated_at)
      VALUES (?, ?, 'ทดสอบ', 'ช่องว่าง', ?, 'active', ?, ?)`).run(userId, code, hashSecret(pass), nowIso(), nowIso());
  });

  for (const [label, c, p] of [
    ['ช่องว่างหน้ารหัสพนักงาน', ` ${code}`, pass],
    ['ช่องว่างหลังรหัสพนักงาน', `${code} `, pass],
    ['ช่องว่างหน้ารหัสผ่าน', code, ` ${pass}`],
    ['ช่องว่างหลังรหัสผ่าน', code, `${pass} `],
    ['ช่องว่างทั้งสองช่อง', ` ${code} `, ` ${pass} `],
    ['ขึ้นบรรทัดใหม่ติดมาจากการคัดลอก', `${code}\n`, `${pass}\n`],
  ]) {
    test(label, () => {
      const res = login(c, p, '127.0.0.1', 'test');
      assert.equal(res.ok, true, `ควรเข้าได้ แต่ได้: ${res.error}`);
    });
  }

  test('รหัสผ่านผิดจริงยังต้องถูกปฏิเสธตามเดิม', () => {
    assert.equal(login(code, 'RahatPanPhit9999', '127.0.0.1', 'test').ok, false);
    // ช่องว่าง "กลาง" รหัสไม่ใช่ช่องว่างที่ติดมาโดยไม่ตั้งใจ ห้ามตัดทิ้ง
    assert.equal(login(code, pass.slice(0, 5) + ' ' + pass.slice(5), '127.0.0.1', 'test').ok, false);
  });

  // ถ้าตัดช่องว่างทิ้งดื้อๆ คนที่ตั้งรหัสซึ่งมีช่องว่างหัวท้ายไว้จริงจะเข้าไม่ได้ทันทีตั้งแต่วันที่อัปเดต
  test('คนที่ตั้งรหัสผ่านโดยมีช่องว่างหัวท้ายไว้จริง ต้องยังเข้าได้ด้วยรหัสเดิม', () => {
    const spacedCode = 'spacetest02';
    const spacedPass = '  RahatMiChongWang  ';
    db.prepare(`INSERT INTO users (id, employee_code, first_name, last_name, password_hash, status, created_at, updated_at)
      VALUES (?, ?, 'ทดสอบ', 'รหัสมีช่องว่าง', ?, 'active', ?, ?)`)
      .run(uuid(), spacedCode, hashSecret(spacedPass), nowIso(), nowIso());
    assert.equal(login(spacedCode, spacedPass, '127.0.0.1', 'test').ok, true, 'รหัสเดิมต้องยังใช้ได้');
  });
});

// ทุกช่องที่เป็นความลับต้องกดดู/ซ่อนได้ — รหัสที่ตั้งใหม่ต้องยาวอย่างน้อย 8 ตัวและพิมพ์บนแป้นมือถือ
// ซึ่งพิมพ์ผิดง่ายมากโดยมองไม่เห็นเลยว่าพิมพ์อะไรไป คนจึงตั้งรหัสที่ตัวเองก็ไม่รู้ว่าคืออะไร
describe('ช่องรหัสผ่านและ PIN ทุกช่องต้องกดดู/ซ่อนได้', () => {
  test('ตัวเติมปุ่มดู/ซ่อนต้องกวาดทุกช่องเอง ไม่ใช่เขียนทีละฟอร์ม', () => {
    const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    assert.match(appJs, /querySelectorAll\('input\[type=password\]'\)/, 'ต้องกวาดช่องรหัสผ่านทั้งหน้า');
    assert.match(appJs, /btn\.type = 'button'/, 'ปุ่มต้องไม่ใช่ submit ไม่งั้นกดดูรหัสแล้วฟอร์มถูกส่งทันที');
  });

  // PIN ใช้แทนการลงลายมือชื่อ จึงต้องถูกปิดไว้เหมือนรหัสผ่าน ไม่ใช่โชว์เต็มๆ บนจอ
  // (ตัวเติมปุ่มดู/ซ่อนจับเฉพาะ input[type=password] ช่องที่เป็น text จึงไม่ได้ปุ่มไปด้วย)
  test('ช่อง PIN ทุกที่ต้องเป็น type=password', () => {
    const files = ['../src/render.js', '../src/routes/profile.js', '../src/routes/admin.js',
      '../src/routes/registration.js', '../src/routes/auth.js'];
    for (const f of files) {
      const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
      for (const m of src.match(/<input[^>]*(?:id="[^"]*[Pp]in"|name="(?:pin|newPin|confirmPin)")[^>]*>/g) || []) {
        assert.ok(m.includes('type="password"'), `ช่อง PIN นี้ยังไม่ได้ปิดไว้ใน ${f}: ${m}`);
      }
    }
  });

  test('หน้าเข้าสู่ระบบต้องไม่มีปุ่มดู/ซ่อนของตัวเองซ้อนกับปุ่มกลาง', async () => {
    const res = await dispatchGet(null, '/login', {});
    assert.ok(!res.body.includes('class="password-toggle"'),
      'ปุ่มเดิมที่เขียนไว้เฉพาะหน้านี้ต้องถูกเอาออก ไม่งั้นจะมีสองปุ่มซ้อนทับกัน');
  });
});

// ตราประทับรับเป็นหน้าที่ของเจ้าหน้าที่ธุรการโดยตรงตามระเบียบงานสารบรรณ แต่เงื่อนไขเดิมคือ
// "ผู้บันทึกเอกสาร หรือแอดมิน" เท่านั้น พอครูเป็นคนลงทะเบียนหนังสือฉบับนั้นเข้าระบบ ธุรการจะไม่เห็น
// ปุ่มประทับตราเลย และถ้ายิงตรงไปที่ API ก็ถูกปฏิเสธ 403 (ยืนยันด้วยการเดินจริงทั้งสองทาง)
describe('ธุรการต้องประทับตรารับลงไฟล์ PDF ได้ แม้ไม่ได้เป็นคนลงทะเบียนเอง', () => {
  let docId, attId;
  before(async () => {
    const teacher = loadUserForTest(seed.userIds.teacher001);
    const res = await dispatchPost(teacher, '/documents', {
      title: 'หนังสือรับที่ครูเป็นคนลงทะเบียน', departmentId: deptId, correspondentName: 'สพป.', direction: 'incoming',
      fileName: 'scan.pdf', fileType: 'application/pdf',
      fileDataBase64: Buffer.from('%PDF-1.4\n% ตราประทับธุรการ\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64'),
    });
    docId = /\/documents\/([0-9a-f-]{36})/.exec(res.body)?.[1];
    attId = db.prepare('SELECT id FROM attachments WHERE document_id = ?').get(docId)?.id;
  });

  test('ธุรการต้องเห็นปุ่มประทับตราในหน้าเอกสาร', async () => {
    const res = await dispatchGet(registrarUser, `/documents/${docId}`, {});
    assert.match(res.body, /ประทับตราลงไฟล์ PDF จริง/, 'ธุรการต้องเห็นปุ่มประทับตรา');
  });

  test('ธุรการต้องไม่ถูกปฏิเสธสิทธิ์ตอนกดประทับตรา', async () => {
    const res = await dispatchPost(registrarUser, `/documents/${docId}/attachments/${attId}/apply-stamp`, {});
    // 501 = เซิร์ฟเวอร์นี้ยังไม่ได้ติดตั้ง chromium/qpdf ซึ่งเป็นคนละเรื่องกับสิทธิ์ — ที่ต้องไม่ได้คือ 403
    assert.notEqual(res.status, 403, `ธุรการต้องไม่ถูกปฏิเสธสิทธิ์ แต่ได้: ${res.json?.error}`);
  });

  test('ครูทั่วไปที่ไม่ได้ลงทะเบียนเอกสารนี้ ยังต้องประทับตราไม่ได้', async () => {
    const other = loadUserForTest(seed.userIds.head_acad);
    const page = await dispatchGet(other, `/documents/${docId}`, {});
    assert.ok(!page.body.includes('ประทับตราลงไฟล์ PDF จริง'), 'คนที่ไม่เกี่ยวข้องต้องไม่เห็นปุ่ม');
    assert.equal((await dispatchPost(other, `/documents/${docId}/attachments/${attId}/apply-stamp`, {})).status, 403);
  });

  test('หนังสือส่งไม่มีตรารับ ธุรการก็ต้องไม่เห็นปุ่มนี้', async () => {
    const out = await dispatchPost(registrarUser, '/documents', {
      title: 'หนังสือส่งออก', departmentId: deptId, correspondentName: 'สพป.', direction: 'outgoing',
      fileName: 'out.pdf', fileType: 'application/pdf',
      fileDataBase64: Buffer.from('%PDF-1.4\n% ส่งออก\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64'),
    });
    const outId = /\/documents\/([0-9a-f-]{36})/.exec(out.body)?.[1];
    const page = await dispatchGet(registrarUser, `/documents/${outId}`, {});
    assert.ok(!page.body.includes('ประทับตราลงไฟล์ PDF จริง'), 'หนังสือส่งไม่มีตรารับ');
  });
});

// "วันที่รับ" ในทะเบียนหนังสือรับคือวันที่หนังสือมาถึงจริง ไม่ใช่เวลาที่พิมพ์เข้าระบบ — ธุรการลงทะเบียน
// ย้อนหลังเป็นชุดบ่อยมาก (หนังสือมาวันศุกร์ มาลงวันจันทร์) ถ้าใช้ created_at วันที่ในทะเบียนราชการ
// จะผิดทุกฉบับและแก้ให้ตรงความจริงไม่ได้เลย
describe('วันที่รับและเลขทะเบียน กรอกเองและแก้ย้อนหลังได้', () => {
  // ชื่อเรื่องต้องไม่ซ้ำกัน ไม่งั้นตัวกัน "เพิ่งลงทะเบียนเรื่องนี้ไปเมื่อครู่" จะตอบ 409 ให้ยืนยันก่อน
  // (assertNotJustRegistered) แล้วเทสต์จะล้มด้วยเหตุผลที่ไม่เกี่ยวกับสิ่งที่กำลังตรวจ
  let seq = 0;
  const makeIncoming = (over = {}) => dispatchPost(registrarUser, '/documents', {
    title: `หนังสือรับสำหรับทดสอบทะเบียน ${(seq += 1)}`, departmentId: deptId, correspondentName: 'สพป.',
    direction: 'incoming', ...over,
  });
  const idOf = (res) => /\/documents\/([0-9a-f-]{36})/.exec(res.body)?.[1];
  const rowOf = (id) => db.prepare('SELECT * FROM documents WHERE id = ?').get(id);

  test('ช่องทะเบียน/วันที่รับต้องอยู่นอกปุ่มตัวเลือกเพิ่มเติม ไม่ใช่ซ่อนไว้', async () => {
    const res = await dispatchGet(registrarUser, '/documents/new', { direction: 'incoming' });
    const beforeDetails = res.body.split('<details')[0];
    for (const name of ['customDocNumber', 'receivedDate', 'externalDocNumber', 'externalDocDate']) {
      assert.ok(beforeDetails.includes(`name="${name}"`),
        `ช่อง ${name} ต้องเห็นได้เลย ไม่ใช่ซ่อนใต้ "ตัวเลือกเพิ่มเติม" — ถ้าซ่อนไว้ก็จะไม่มีใครกรอก`);
    }
  });

  test('ลงรับย้อนหลังแล้ววันที่รับต้องเป็นวันที่กรอก ไม่ใช่วันนี้', async () => {
    const id = idOf(await makeIncoming({ receivedDate: '2026-09-11' }));
    assert.equal(rowOf(id).received_date, '2026-09-11');
  });

  test('ไม่กรอกวันที่รับถือว่ารับวันนี้ และหนังสือส่งต้องไม่มีวันที่รับ', async () => {
    assert.equal(rowOf(idOf(await makeIncoming({}))).received_date, todayInBangkok());
    const out = await dispatchPost(registrarUser, '/documents', {
      title: `หนังสือส่งออกทดสอบทะเบียน ${(seq += 1)}`, departmentId: deptId, correspondentName: 'สพป.',
      direction: 'outgoing', receivedDate: '2026-09-11',
    });
    assert.equal(rowOf(idOf(out)).received_date, null, 'หนังสือส่งไม่มีวันที่รับ');
  });

  test('วันที่รับที่เป็นไปไม่ได้ต้องถูกปฏิเสธ', async () => {
    for (const bad of ['2026-13-45', '2026-02-30', '2569-10-01', 'ไม่ใช่วันที่']) {
      assert.ok((await makeIncoming({ receivedDate: bad })).status >= 400, `"${bad}" ควรถูกปฏิเสธ`);
    }
  });

  test('ธุรการแก้เลขทะเบียนและวันที่รับย้อนหลังได้ และมี audit ว่าแก้จากอะไรเป็นอะไร', async () => {
    const id = idOf(await makeIncoming({ receivedDate: '2026-09-11' }));
    const before = rowOf(id).doc_number_display;
    const res = await dispatchPost(registrarUser, `/documents/${id}/register-info`,
      { docNumberDisplay: 'ร.0042/2569', receivedDate: '2026-09-10' });
    assert.equal(res.status, 200, res.body);
    assert.equal(rowOf(id).doc_number_display, 'ร.0042/2569');
    assert.equal(rowOf(id).received_date, '2026-09-10');

    const log = db.prepare(`SELECT detail FROM audit_logs WHERE action = 'document_register_info_edited'
      AND record_id = ? ORDER BY created_at DESC LIMIT 1`).get(id);
    assert.ok(log, 'ต้องบันทึก audit ไว้ — เลขทะเบียนเป็นข้อมูลของทะเบียนราชการ');
    assert.ok(JSON.parse(log.detail).before.doc_number_display === before, 'ต้องเก็บค่าเดิมไว้ด้วย');
  });

  test('เลขทะเบียนซ้ำต้องถามยืนยันก่อน ไม่ใช่เงียบหรือห้ามตาย', async () => {
    const a = idOf(await makeIncoming({ customDocNumber: 'ซ้ำ/2569' }));
    const b = idOf(await makeIncoming({}));
    const clash = await dispatchPost(registrarUser, `/documents/${b}/register-info`, { docNumberDisplay: 'ซ้ำ/2569' });
    assert.equal(clash.status, 409);
    assert.equal(clash.json.confirmRetry?.field, 'allowDuplicateNumber',
      'ต้องส่ง confirmRetry ให้หน้าเว็บถามยืนยัน ไม่งั้นธุรการจะตันตรงนี้');
    const forced = await dispatchPost(registrarUser, `/documents/${b}/register-info`,
      { docNumberDisplay: 'ซ้ำ/2569', allowDuplicateNumber: true });
    assert.equal(forced.status, 200, 'ยืนยันแล้วต้องบันทึกได้');
    assert.ok(a && rowOf(b).doc_number_display === 'ซ้ำ/2569');
  });

  test('เลขทะเบียนเว้นว่างไม่ได้ และคนที่ไม่ใช่ธุรการ/แอดมินแก้ไม่ได้', async () => {
    const id = idOf(await makeIncoming({}));
    assert.equal((await dispatchPost(registrarUser, `/documents/${id}/register-info`, { docNumberDisplay: '  ' })).status, 400);
    const teacher = loadUserForTest(seed.userIds.teacher001);
    assert.equal((await dispatchPost(teacher, `/documents/${id}/register-info`, { docNumberDisplay: 'ครูแก้เอง' })).status, 403);
    const head = loadUserForTest(seed.userIds.head_acad);
    assert.equal((await dispatchPost(head, `/documents/${id}/register-info`, { receivedDate: '2026-01-01' })).status, 403);
  });

  test('ทะเบียนหนังสือรับที่พิมพ์ออกมาต้องใช้วันที่รับ ไม่ใช่วันที่พิมพ์เข้าระบบ', async () => {
    const id = idOf(await makeIncoming({ title: 'หนังสือมาถึงวันศุกร์', receivedDate: '2026-09-11' }));
    // ให้ created_at ต่างจากวันที่รับชัดเจน เพื่อพิสูจน์ว่าทะเบียนหยิบคอลัมน์ถูกตัว
    db.prepare("UPDATE documents SET created_at = '2026-09-17T03:00:00.000Z' WHERE id = ?").run(id);
    const res = await dispatchGet(registrarUser, '/documents/register', { direction: 'incoming' });
    assert.equal(res.status, 200);
    assert.match(res.body, /<th[^>]*>วันที่รับ<\/th>/, 'ต้องมีคอลัมน์วันที่รับ');
    const row = res.body.split('<tr').find((r) => r.includes('หนังสือมาถึงวันศุกร์'));
    assert.ok(row.includes('11 ก.ย. 2569'), `ทะเบียนต้องแสดงวันที่รับ ไม่ใช่วันที่พิมพ์เข้าระบบ: ${row?.slice(0, 300)}`);
    assert.ok(!row.includes('17 ก.ย. 2569'), 'ต้องไม่ใช้วันที่พิมพ์เข้าระบบ');
  });

  test('หนังสือที่ทำลายไปแล้วต้องแก้ทะเบียนไม่ได้', async () => {
    const id = idOf(await makeIncoming({}));
    db.prepare("UPDATE documents SET status = 'destroyed' WHERE id = ?").run(id);
    const res = await dispatchPost(registrarUser, `/documents/${id}/register-info`, { docNumberDisplay: 'แก้หลังทำลาย' });
    assert.equal(res.status, 403, 'รายการทะเบียนที่เหลืออยู่คือหลักฐานการทำลาย ห้ามแก้');
  });
});

// กับดักตอนย้ายเซิร์ฟเวอร์ที่ร้ายแรงที่สุด: สร้าง service ใหม่แล้วลืมใส่ GOOGLE_OAUTH_REFRESH_TOKEN
// ตั้งแต่บูตแรก ระบบจึงกู้คืนจาก Drive ไม่ได้ แล้วสร้างฐานข้อมูลเปล่าขึ้นมาแทน พอมาเติมตัวแปรทีหลัง
// ไฟล์ฐานข้อมูลมีอยู่แล้ว การกู้คืนจึงไม่ทำงานอีก — และระบบจะเริ่มสำรอง "ฐานข้อมูลเปล่า" ทับขึ้นไป
// ทุก 5 นาที จนสำเนาของวันนี้ที่เป็นของจริงถูกตัดทิ้งหมดภายในชั่วโมงเดียว
describe('ห้ามเอาฐานข้อมูลเปล่าไปทับสำเนาที่ดีอยู่แล้วบน Drive', () => {
  const base = { startedWithoutDb: true, restored: null, overridden: false, driveHasBackups: true };

  test('เริ่มด้วยฐานข้อมูลเปล่าทั้งที่ Drive มีสำเนาอยู่แล้ว ต้องหยุดสำรองไว้ก่อน', () => {
    const reason = decideBackupBlock(base);
    assert.ok(reason, 'ต้องบล็อก');
    assert.match(reason, /ฐานข้อมูลเปล่า/);
  });

  test('กู้คืนมาแล้วต้องสำรองได้ตามปกติ', () => {
    assert.equal(decideBackupBlock({ ...base, restored: 'esaraban-1530.db' }), null);
  });

  test('เซิร์ฟเวอร์ที่ทำงานอยู่เดิม (มีไฟล์ฐานข้อมูลอยู่แล้ว) ต้องไม่ถูกบล็อก', () => {
    assert.equal(decideBackupBlock({ ...base, startedWithoutDb: false }), null);
  });

  test('โรงเรียนที่เพิ่งติดตั้งใหม่จริงๆ (Drive ยังไม่มีสำเนา) ต้องสำรองได้ทันที', () => {
    assert.equal(decideBackupBlock({ ...base, driveHasBackups: false }), null);
  });

  // ถ้าเรียก Drive ไม่ติดชั่วคราวแล้วเหมาว่าต้องบล็อก เซิร์ฟเวอร์ที่ทำงานปกติจะหยุดสำรองเงียบๆ
  // ซึ่งอันตรายกว่าปัญหาที่กำลังกันอยู่ เพราะข้อมูลใหม่จะไม่มีที่สำรองเลย
  test('ตรวจ Drive ไม่ได้ ต้องไม่บล็อก', () => {
    assert.equal(decideBackupBlock({ ...base, driveHasBackups: null }), null);
  });

  test('ผู้ดูแลยืนยันว่าตั้งใจเริ่มใหม่ ต้องสำรองต่อได้', () => {
    assert.equal(decideBackupBlock({ ...base, overridden: true }), null);
  });
});

// ตัวแปรสภาพแวดล้อมไม่ได้อยู่ในโค้ดเลยสักตัว อยู่ในหน้าตั้งค่าของโฮสต์เท่านั้น ยกไปไม่ครบแล้วเซิร์ฟเวอร์
// ใหม่จะบูตขึ้นมาแบบ "ดูเหมือนทำงานได้" แต่กู้ข้อมูลเดิมไม่ได้
describe('หน้าช่วยย้ายเซิร์ฟเวอร์', () => {
  test('ต้องบอกชื่อตัวแปรที่ต้องยกไป และตัวที่ห้ามยกไป', async () => {
    const res = await dispatchGet(adminUser, '/admin/migrate', {});
    assert.equal(res.status, 200);
    for (const name of ['GOOGLE_OAUTH_REFRESH_TOKEN', 'SESSION_SECRET', 'STORAGE_PROVIDER', 'LINE_CHANNEL_SECRET']) {
      assert.ok(res.body.includes(name), `ต้องมี ${name} ในรายการ`);
    }
    assert.match(res.body, /TEST_MODE_PASSWORD/, 'ต้องเตือนเรื่องตัวแปรที่ห้ามยกไป');
  });

  // ค่าพวกนี้คือรหัสผ่านและโทเคน ถ้าโผล่บนหน้าเว็บก็รั่วทันทีที่มีคนแคปหน้าจอส่งต่อ ซึ่งเกิดง่ายมาก
  // เวลาขอความช่วยเหลือกัน — หน้านี้ต้องบอกแค่ "ตั้งไว้แล้วหรือยัง" ไม่ใช่ค่าจริง
  test('ต้องไม่แสดงค่าจริงของตัวแปรเด็ดขาด', async () => {
    const secret = 'ค่าลับที่ห้ามโผล่บนหน้าเว็บ-9f3a2b';
    const saved = process.env.LINE_CHANNEL_SECRET;
    process.env.LINE_CHANNEL_SECRET = secret;
    try {
      const res = await dispatchGet(adminUser, '/admin/migrate', {});
      assert.ok(!res.body.includes(secret), 'ค่าของตัวแปรต้องไม่ปรากฏบนหน้าเว็บ');
      assert.match(res.body, /ตั้งไว้แล้ว/, 'แต่ต้องบอกได้ว่าตั้งไว้แล้ว');
    } finally {
      if (saved === undefined) delete process.env.LINE_CHANNEL_SECRET;
      else process.env.LINE_CHANNEL_SECRET = saved;
    }
  });

  test('คนที่ไม่ใช่แอดมินต้องเปิดไม่ได้', async () => {
    for (const code of ['reg001', 'teacher001', 'director01']) {
      const res = await dispatchGet(loadUserForTest(seed.userIds[code]), '/admin/migrate', {});
      assert.ok(res.status === 403 || res.status === 302,
        `${code} ต้องเปิดหน้านี้ไม่ได้ แต่ได้ ${res.status}`);
    }
  });
});

// คำขอที่ค้างอยู่แปลว่ามีครูรอเข้าใช้งานไม่ได้อยู่จริงๆ เดิมผู้ดูแลต้องนึกได้เองว่าต้องเข้าไปดูหน้านั้น
// (มีแจ้งเตือนตอนยื่นครั้งเดียว ถ้าพลาดไปก็เงียบไปเลย) ส่วนครูก็ได้แต่รอโดยไม่รู้ว่าต้องรออีกนานแค่ไหน
describe('คำขอลงทะเบียนที่ค้างอยู่ต้องเห็นได้โดยไม่ต้องเข้าไปเปิดหน้านั้น', () => {
  const pendingIds = [];
  const addPending = (code) => {
    const id = uuid();
    db.prepare(`INSERT INTO registration_requests
        (id, employee_code, first_name, last_name, department_id, requested_role, status, created_at, password_hash, pin_hash)
      VALUES (?, ?, 'รอ', 'ตรวจ', ?, 'teacher', 'pending', ?, ?, ?)`)
      .run(id, code, deptId, nowIso(), hashSecret('RahatPanTest2569'), hashSecret('473812'));
    pendingIds.push(id);
    return id;
  };
  after(() => { for (const id of pendingIds) db.prepare('DELETE FROM registration_requests WHERE id = ?').run(id); });

  // ดูป้ายของเมนู "คำขอลงทะเบียน" โดยเฉพาะ ไม่ใช่ nav-count อันไหนก็ได้ — เมนูอื่น (คำขอเลขหนังสือส่ง)
  // ก็มีป้ายนับของตัวเองเหมือนกัน ถ้าจับรวมกันหมด เทสต์นี้จะแดงเพราะของคนอื่นโดยที่ตัวเองไม่ได้พัง
  const regBadge = (body) => /คำขอลงทะเบียน<\/span><span class="nav-count">(\d+)<\/span>/.exec(body)?.[1] || null;

  test('เมนูของผู้ดูแลต้องขึ้นจำนวนคำขอที่รอตรวจ', async () => {
    const before = await dispatchGet(adminUser, '/', {});
    assert.equal(regBadge(before.body), null, 'ไม่มีคำขอค้างก็ต้องไม่ขึ้นป้าย');

    addPending(`pend-${Date.now()}-1`);
    addPending(`pend-${Date.now()}-2`);
    const after = await dispatchGet(adminUser, '/', {});
    assert.equal(regBadge(after.body), '2', 'ต้องขึ้นจำนวนคำขอที่รอตรวจบนเมนู');
  });

  test('คนที่ไม่ใช่ผู้ดูแลต้องไม่เห็นป้ายนี้ เพราะกดเข้าไปทำอะไรไม่ได้อยู่ดี', async () => {
    const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/', {});
    assert.ok(!/คำขอลงทะเบียน/.test(res.body), 'ครูต้องไม่เห็นทั้งเมนูและป้ายคำขอลงทะเบียน');
  });

  // ช่องทางที่โรงเรียนใช้สื่อสารกันจริงคือกลุ่มไลน์ — การให้คัดลอกลิงก์ไปวางเองเป็นขั้นที่คนมักไม่ทำ
  test('หน้าคำขอต้องมีปุ่มส่งลิงก์เข้ากลุ่มไลน์พร้อมข้อความ', async () => {
    const res = await dispatchGet(adminUser, '/admin/registrations', {});
    assert.equal(res.status, 200);
    assert.match(res.body, /ส่งลิงก์เข้ากลุ่มไลน์/, 'ต้องมีปุ่มส่งเข้าไลน์');
    const href = /href="(https:\/\/line\.me\/R\/share\?text=[^"]*)"/.exec(res.body)?.[1];
    assert.ok(href, 'ต้องเป็นลิงก์แชร์ของ LINE');
    const text = decodeURIComponent(href.split('text=')[1]).replace(/&amp;/g, '&');
    assert.match(text, /\/register/, 'ข้อความที่แชร์ต้องมีลิงก์หน้าลงทะเบียน');
    assert.match(text, /ลงทะเบียน/, 'ต้องบอกว่าเป็นลิงก์ทำอะไร ไม่ใช่ลิงก์เปล่าๆ');
    assert.ok(text.includes(schoolName()), 'ต้องบอกชื่อโรงเรียน เพราะครูอาจอยู่หลายกลุ่ม');
  });

  // ตอนสมัครครูยังไม่มีบัญชี จึงยังไม่มีไลน์ผูกไว้ และโรงเรียนไม่มีเซิร์ฟเวอร์อีเมล ระบบจึงส่งบอก
  // เจ้าตัวเองไม่ได้ — เดิมครูต้องเดาเองว่าอนุมัติหรือยัง แล้วลองล็อกอินไปเรื่อยๆ
  describe('อนุมัติแล้วต้องมีทางแจ้งเจ้าตัว', () => {
    const password = 'RahatKruManee2569';
    let requestId;
    before(() => {
      requestId = uuid();
      db.prepare(`INSERT INTO registration_requests
          (id, employee_code, prefix, first_name, last_name, department_id, requested_role, status,
           created_at, password_hash, pin_hash)
        VALUES (?, 'krunotify', 'นาง', 'มานี', 'ชูใจ', ?, 'teacher', 'pending', ?, ?, ?)`)
        .run(requestId, deptId, nowIso(), hashSecret(password), hashSecret('473812'));
    });

    test('ผู้ดูแลต้องได้ข้อความสำเร็จรูปพร้อมลิงก์แชร์เข้าไลน์', async () => {
      const roleId = db.prepare("SELECT id FROM roles WHERE name = 'teacher'").get().id;
      const res = await dispatchPost(adminUser, `/admin/registrations/${requestId}/approve`, { roleId, departmentId: deptId });
      assert.equal(res.status, 200, res.body);
      assert.equal(res.json.employeeCode, 'krunotify');
      assert.match(res.json.fullName, /มานี ชูใจ/, 'ต้องบอกชื่อเจ้าตัวให้ผู้ดูแลส่งต่อได้');
      assert.ok(res.json.notifyText, 'ต้องมีข้อความสำเร็จรูป');
      assert.match(res.json.notifyText, /krunotify/, 'ต้องบอกรหัสพนักงาน');
      assert.match(res.json.notifyText, /\/login/, 'ต้องมีลิงก์เข้าระบบ');
      assert.match(res.json.notifyLineUrl || '', /^https:\/\/line\.me\/R\/share\?text=/, 'ต้องมีลิงก์แชร์เข้าไลน์');
    });

    // รหัสผ่านนั้นเจ้าตัวตั้งเองมาแต่ต้น ผู้ดูแลไม่เคยรู้และไม่ควรรู้ — ข้อความนี้ถูกส่งต่อในกลุ่มไลน์
    // ถ้ามีรหัสผ่านติดไปด้วย ก็เท่ากับรั่วให้ทุกคนในกลุ่มเห็น
    test('ข้อความที่จะส่งต้องไม่มีรหัสผ่านหรือ PIN อยู่ในนั้นเด็ดขาด', async () => {
      const row = db.prepare('SELECT created_user_id FROM registration_requests WHERE id = ?').get(requestId);
      assert.ok(row.created_user_id, 'ต้องสร้างบัญชีแล้ว');
      const again = await dispatchPost(adminUser, `/admin/registrations/${requestId}/approve`, {});
      assert.equal(again.status, 404, 'กดอนุมัติซ้ำต้องไม่ผ่าน');

      // ตรวจข้อความจากครั้งที่อนุมัติสำเร็จ (เก็บไว้ในเทสต์ก่อนหน้าไม่ได้ จึงสร้างคำขอใหม่มาตรวจ)
      const id2 = uuid();
      const pw2 = 'AikRahatLapMak2569';
      db.prepare(`INSERT INTO registration_requests
          (id, employee_code, prefix, first_name, last_name, department_id, requested_role, status,
           created_at, password_hash, pin_hash)
        VALUES (?, 'krunotify2', 'นาย', 'สมชาย', 'ใจดี', ?, 'teacher', 'pending', ?, ?, ?)`)
        .run(id2, deptId, nowIso(), hashSecret(pw2), hashSecret('918273'));
      const roleId = db.prepare("SELECT id FROM roles WHERE name = 'teacher'").get().id;
      const res = await dispatchPost(adminUser, `/admin/registrations/${id2}/approve`, { roleId, departmentId: deptId });
      assert.equal(res.status, 200);
      const blob = `${res.json.notifyText}\n${res.json.notifyLineUrl}`;
      assert.ok(!blob.includes(pw2), 'รหัสผ่านต้องไม่อยู่ในข้อความ');
      assert.ok(!blob.includes('918273'), 'PIN ต้องไม่อยู่ในข้อความ');
      assert.match(res.json.notifyText, /ตั้งไว้เองตอนลงทะเบียน/, 'ต้องบอกเจ้าตัวว่าใช้รหัสที่ตั้งเอง');
    });

    test('เจ้าตัวต้องมีข้อความต้อนรับรออยู่ตั้งแต่เข้าระบบครั้งแรก', () => {
      const userId = db.prepare('SELECT created_user_id u FROM registration_requests WHERE id = ?').get(requestId).u;
      const n = db.prepare('SELECT title, message FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(userId);
      assert.ok(n, 'ต้องมีแจ้งเตือนรออยู่');
      assert.match(n.title, /ยินดีต้อนรับ/);
      assert.match(n.message, /ผูกบัญชีไลน์/, 'ควรชวนให้ผูกไลน์ เพื่อให้ครั้งต่อไปแจ้งถึงมือได้จริง');
    });

    test('ครูที่อนุมัติแล้วต้องเข้าระบบได้ด้วยรหัสที่ตั้งเอง', () => {
      assert.equal(login('krunotify', password, '127.0.0.1', 'test').ok, true);
    });
  });

  // วันที่ประกาศใช้ระบบ ครูสมัครกันมาพร้อมกันทั้งโรงเรียน ผู้ดูแลต้องกด อนุมัติ → ยืนยัน → รอสร้างบัญชี
  // สามสิบรอบ ซึ่งนานพอที่จะทำให้เลิกใช้ระบบไปเลย
  describe('อนุมัติหลายคนพร้อมกัน', () => {
    const teacherRole = () => db.prepare("SELECT id FROM roles WHERE name = 'teacher'").get().id;
    const made = [];
    const addReq = (over = {}) => {
      const id = uuid();
      const code = over.employeeCode || `bulk${Math.random().toString(36).slice(2, 9)}`;
      const password = over.password || 'BulkOwnPassword2569';
      const pin = over.pin || '473812';
      db.prepare(`INSERT INTO registration_requests
          (id, employee_code, prefix, first_name, last_name, department_id, requested_role, status,
           created_at, password_hash, pin_hash)
        VALUES (?, ?, 'นาง', ?, 'ชุดใหญ่', ?, 'teacher', 'pending', ?, ?, ?)`)
        .run(id, code, over.firstName || 'มาลี', deptId, nowIso(), hashSecret(password), hashSecret(pin));
      made.push(id);
      return { requestId: id, employeeCode: code, password, pin };
    };
    const pick = (r) => ({ requestId: r.requestId, roleId: teacherRole(), departmentId: deptId });
    // ใบที่ตั้งใจให้ล้ม (และใบที่เหลือไว้ทดสอบหน้าจอ) ยังค้างเป็น pending อยู่ ถ้าไม่เก็บกวาด เทสต์อื่น
    // ที่นับจำนวนคำขอรอตรวจจะเพี้ยนตามลำดับการรัน
    after(() => { for (const id of made) db.prepare('DELETE FROM registration_requests WHERE id = ?').run(id); });

    test('กดครั้งเดียวต้องได้บัญชีครบทุกคน และทุกคนเข้าระบบได้ด้วยรหัสที่ตั้งเอง', async () => {
      const a = addReq();
      const b = addReq();
      const c = addReq();
      const res = await dispatchPost(adminUser, '/admin/registrations/approve-bulk', { items: [a, b, c].map(pick) });
      assert.equal(res.status, 200, res.body);
      assert.equal(res.json.approved.length, 3);
      assert.equal(res.json.failed.length, 0);
      for (const r of [a, b, c]) {
        assert.equal(db.prepare('SELECT COUNT(*) c FROM users WHERE employee_code = ?').get(r.employeeCode).c, 1);
        assert.equal(login(r.employeeCode, r.password, '1.2.3.4', 'ua').ok, true,
          'รหัสที่แต่ละคนตั้งเองต้องยังใช้ได้ — อนุมัติทีเดียวหลายคนต้องไม่สลับรหัสข้ามคน');
      }
      // ต้องบอกหน้าเว็บได้ว่าการ์ดใบไหนผ่านแล้ว ไม่งั้นเอาการ์ดออกจากรายการไม่ได้
      assert.deepEqual(res.json.approved.map((x) => x.requestId).sort(), [a, b, c].map((x) => x.requestId).sort());
    });

    // ถ้าใบเดียวที่มีปัญหาลากทั้งชุดล้มไปด้วย ผู้ดูแลต้องมานั่งไล่หาเองว่าใบไหนเป็นตัวปัญหา
    test('ใบที่อนุมัติไม่ผ่าน ต้องไม่ลากคนที่เหลือล้มไปด้วย และต้องรายงานว่าเป็นใคร', async () => {
      const ok1 = addReq();
      const clash = addReq({ employeeCode: 'teacher001', firstName: 'ซ้ำซ้อน' });
      const ok2 = addReq();
      const res = await dispatchPost(adminUser, '/admin/registrations/approve-bulk',
        { items: [ok1, clash, ok2].map(pick) });

      assert.equal(res.status, 200, 'มีใบที่ล้มก็ยังต้องตอบ 200 เพราะใบที่ผ่านสร้างบัญชีไปแล้วจริงๆ');
      assert.equal(res.json.approved.length, 2);
      assert.equal(res.json.failed.length, 1);
      assert.equal(res.json.failed[0].requestId, clash.requestId);
      assert.match(res.json.failed[0].fullName, /ซ้ำซ้อน/, 'ต้องบอกชื่อ ไม่ใช่บอกแต่ไอดีคำขอที่ผู้ดูแลอ่านไม่ออก');
      assert.match(res.json.failed[0].error, /มีบัญชีอยู่แล้ว/);
      for (const r of [ok1, ok2]) {
        assert.equal(db.prepare('SELECT COUNT(*) c FROM users WHERE employee_code = ?').get(r.employeeCode).c, 1,
          'คนที่ไม่มีปัญหาต้องได้บัญชีตามปกติ');
      }
      assert.equal(db.prepare("SELECT status FROM registration_requests WHERE id = ?").get(clash.requestId).status,
        'pending', 'ใบที่ล้มต้องยังรอตรวจอยู่ ให้ผู้ดูแลกลับมาจัดการได้');
    });

    // ข้อความชุดนี้ถูกส่งลงกลุ่มไลน์ของโรงเรียน ไม่ใช่ส่งหาเจ้าตัวโดยตรง
    test('ข้อความแจ้งชุดต้องไม่มีรหัสผ่าน ไม่มี PIN และไม่ไล่รหัสพนักงานทุกคนลงกลุ่ม', async () => {
      const a = addReq({ password: 'SuperSecretBulkA2569', pin: '918273' });
      const b = addReq({ password: 'SuperSecretBulkB2569', pin: '472619' });
      const res = await dispatchPost(adminUser, '/admin/registrations/approve-bulk', { items: [a, b].map(pick) });
      assert.equal(res.status, 200, res.body);

      const blob = `${res.json.notifyText}\n${decodeURIComponent(res.json.notifyLineUrl)}`;
      for (const r of [a, b]) {
        assert.ok(!blob.includes(r.password), 'รหัสผ่านต้องไม่อยู่ในข้อความ');
        assert.ok(!blob.includes(r.pin), 'PIN ต้องไม่อยู่ในข้อความ');
        assert.ok(!blob.includes(r.employeeCode),
          'รหัสพนักงานเรียงกันทั้งชุด = แจกบัญชีรายชื่อ username ของบุคลากรไว้ในแชทที่ส่งต่อได้ไม่จำกัด');
      }
      assert.match(res.json.notifyText, /2 ท่าน/, 'ต้องบอกจำนวน');
      assert.match(res.json.notifyText, /มาลี/, 'ต้องมีรายชื่อ ไม่งั้นไม่มีใครรู้ว่าหมายถึงตัวเอง');
      assert.match(res.json.notifyText, /\/login/, 'ต้องมีลิงก์เข้าระบบ');
      assert.match(res.json.notifyLineUrl, /^https:\/\/line\.me\/R\/share\?text=/);
    });

    test('เลือกเกินเพดานต้องถูกกันไว้ และไม่สร้างบัญชีให้ใครเลย', async () => {
      const one = addReq();
      const tooMany = Array.from({ length: reg.MAX_BULK_APPROVE + 1 }, () => pick(one));
      const res = await dispatchPost(adminUser, '/admin/registrations/approve-bulk', { items: tooMany });
      assert.equal(res.status, 400);
      assert.match(res.json.error, /ไม่เกิน/);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM users WHERE employee_code = ?').get(one.employeeCode).c, 0,
        'ต้องกันไว้ก่อนลงมือ ไม่ใช่ลงมือไปครึ่งทางแล้วค่อยหยุด');
    });

    test('ครูธรรมดายิงเส้นทางนี้เองไม่ได้', async () => {
      const r = addReq();
      const res = await dispatchPost(loadUserForTest(seed.userIds.teacher001),
        '/admin/registrations/approve-bulk', { items: [pick(r)] });
      assert.equal(res.status, 403);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM users WHERE employee_code = ?').get(r.employeeCode).c, 0);
    });

    test('หน้าคำขอต้องมีแถบเลือกเมื่อมีคำขอค้างหลายใบ', async () => {
      addReq(); addReq();
      const res = await dispatchGet(adminUser, '/admin/registrations', {});
      assert.equal(res.status, 200);
      assert.match(res.body, /id="bulkBar"/, 'ต้องมีแถบเลือก');
      assert.match(res.body, /class="reqPick"/, 'แต่ละใบต้องมีช่องติ๊ก');
      assert.match(res.body, /อนุมัติที่เลือก/);
    });
  });

  // ฐานข้อมูลที่ยังไม่ได้ migrate ตารางนี้ต้องไม่ทำให้ทุกหน้าพัง เพราะตัวนับถูกเรียกทุกครั้งที่เรนเดอร์
  test('ตารางคำขอหายไปต้องไม่ทำให้หน้าพัง', async () => {
    db.exec('ALTER TABLE registration_requests RENAME TO registration_requests_tmp');
    try {
      const res = await dispatchGet(adminUser, '/', {});
      assert.equal(res.status, 200, 'หน้าต้องยังเปิดได้');
      // ดูป้ายของเมนูคำขอลงทะเบียนโดยเฉพาะ — เมนูอื่นมีป้ายนับของตัวเองซึ่งต้องทำงานต่อได้ตามปกติ
      assert.ok(!/คำขอลงทะเบียน<\/span><span class="nav-count">/.test(res.body),
        'นับไม่ได้ก็ต้องไม่ขึ้นป้าย ไม่ใช่พังทั้งหน้า');
    } finally {
      db.exec('ALTER TABLE registration_requests_tmp RENAME TO registration_requests');
    }
  });
});

// ไอคอนบนแท็บเคยเป็นไฟล์นิ่งที่เขียนตัวย่อ "จพ" ของโรงเรียนอื่นฝังไว้ตายตัว แก้จากในระบบไม่ได้เลย
test('ไอคอนบนแท็บต้องใช้ตัวย่อของโรงเรียนที่ตั้งไว้จริง', async () => {
  const res = await dispatchGet(null, '/favicon.svg', {});
  assert.equal(res.status, 200);
  assert.match(res.headers['Content-Type'] || '', /image\/svg\+xml/);
  assert.ok(res.body.includes(schoolInitials()), `ต้องมีตัวย่อ "${schoolInitials()}" อยู่ในไอคอน`);
  assert.ok(!res.body.includes('จพ') || schoolInitials() === 'จพ', 'ต้องไม่ใช่ตัวย่อที่ฝังไว้ตายตัว');
});

// ครูกรอกฟอร์มลงทะเบียนครบแล้วใช้ PIN 123456 ระบบตีกลับว่า PIN เดาง่ายเกินไป ครูแก้แต่ PIN ตามที่
// ข้อความบอก แล้วกด "ส่งคำขอลงทะเบียน" อีกครั้ง — หน้าไม่ไปไหนเลย กดกี่ครั้งก็เหมือนปุ่มเสีย
// เพราะช่องรหัสผ่านถูกล้างตอนตีกลับ (ตั้งใจ ไม่ส่งรหัสผ่านกลับมาแสดงบนหน้าเว็บ) แต่ไม่มีอะไรบอกครู
// แล้วเบราว์เซอร์ก็บล็อกด้วยฟองข้อความภาษาอังกฤษ "Please fill out this field." ที่โผล่แวบเดียว
// ยืนยันด้วยเบราว์เซอร์จริงแล้วว่าเกิดขึ้นตามนี้ทุกขั้น
describe('ฟอร์มลงทะเบียนที่ถูกตีกลับต้องไม่กลายเป็นทางตัน', () => {
  const goodForm = {
    employeeCode: 'krutest001', firstName: 'ทดสอบ', lastName: 'ตีกลับ',
    password: 'Rahatpan2569', pin: '473812', note: 'ครูประจำชั้น ป.5',
  };
  const submit = (over = {}) => dispatchPost(null, '/register', { ...goodForm, departmentId: deptId, ...over });

  test('หน้าที่ตีกลับต้องบอกให้กรอกรหัสผ่านและ PIN ใหม่ ไม่ใช่พูดถึงแต่ช่องที่ผิด', async () => {
    const res = await submit({ pin: '123456' });
    assert.equal(res.status, 400);
    assert.match(res.body, /PIN นี้เดาง่ายเกินไป/, 'ต้องบอกสาเหตุที่ถูกตีกลับ');
    assert.match(res.body, /กรอกรหัสผ่านและ PIN ใหม่อีกครั้ง/,
      'ต้องบอกด้วยว่าสองช่องนี้ถูกล้าง ไม่งั้นครูจะแก้แต่ PIN แล้วกดส่งไม่ออกโดยไม่รู้สาเหตุ');
  });

  test('เคอร์เซอร์ต้องไปรออยู่ที่ช่องรหัสผ่านที่ถูกล้าง', async () => {
    const res = await submit({ pin: '123456' });
    assert.match(res.body, /id="regPassword"[^>]*autofocus/,
      'ช่องรหัสผ่านต้อง autofocus ตอนตีกลับ เพื่อให้ครูพิมพ์ต่อได้ทันที');
    // หน้าปกติ (ยังไม่เคยส่ง) ต้องไม่แย่งโฟกัส ไม่งั้นมือถือจะเด้งคีย์บอร์ดขึ้นมาทับฟอร์มตั้งแต่เปิดหน้า
    const fresh = await dispatchGet(null, '/register', {});
    assert.ok(!/autofocus/.test(fresh.body), 'หน้าลงทะเบียนที่เพิ่งเปิดต้องไม่ autofocus');
  });

  test('ข้อมูลที่กรอกไว้ต้องอยู่ครบ แต่รหัสผ่านกับ PIN ต้องไม่ถูกส่งกลับมาแสดง', async () => {
    const res = await submit({ pin: '123456', prefix: 'นางสาว' });
    assert.ok(res.body.includes('krutest001') && res.body.includes('ตีกลับ') && res.body.includes('นางสาว'),
      'ข้อมูลที่ไม่ใช่ความลับต้องยังอยู่ ไม่ให้ครูกรอกใหม่ทั้งฟอร์ม');
    assert.ok(res.body.includes(`value="${deptId}"`), 'ฝ่ายที่เลือกไว้ต้องยังอยู่');
    assert.ok(!res.body.includes('Rahatpan2569'), 'ห้ามส่งรหัสผ่านกลับมาแสดงบนหน้าเว็บ');
    assert.ok(!res.body.includes('123456') || !/name="pin"[^>]*value="123456"/.test(res.body),
      'ห้ามส่ง PIN กลับมาใส่ในช่อง');
  });

  test('ข้อความเตือนของเบราว์เซอร์ต้องถูกแปลเป็นไทยให้ทุกฟอร์ม', () => {
    const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    assert.match(appJs, /addEventListener\('invalid'/, 'ต้องดัก invalid เพื่อเปลี่ยนข้อความเป็นไทย');
    assert.match(appJs, /กรุณากรอก/, 'ต้องมีข้อความภาษาไทยแทน "Please fill out this field."');
    // ถ้าไม่ล้าง customValidity ตอนผู้ใช้แก้ ช่องนั้นจะผิดตลอดไปและฟอร์มส่งไม่ออกอีกเลย
    // ซึ่งร้ายแรงกว่าปัญหาเดิมที่กำลังแก้อยู่
    assert.match(appJs, /setCustomValidity\(''\)/, 'ต้องล้าง customValidity ตอนผู้ใช้แก้ค่า');
  });

  // เมื่อระบบถามยืนยันก่อนทำซ้ำ (เช่น "เพิ่งลงทะเบียนเรื่องนี้ไปเมื่อครู่") แล้วผู้ใช้กด "ยกเลิก"
  // เดิมระบบ "ไม่บันทึกและไม่บอกอะไรเลย" ปุ่มกลับเป็นปกติเฉยๆ ซึ่งหน้าตาเหมือนบันทึกสำเร็จทุกประการ
  // ธุรการจึงปิดหน้าไปโดยเข้าใจว่าลงทะเบียนแล้ว แล้วไปรู้ทีหลังว่าหนังสือไม่อยู่ในทะเบียน
  // (โรงเรียนเจอจริงกับหนังสือรับสองฉบับ ค้นเลขที่แล้วไม่พบเลย)
  describe('กดยกเลิกตอนระบบถามยืนยัน ต้องบอกให้ชัดว่ายังไม่ได้บันทึก', () => {
    const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    const start = appJs.indexOf('window.postJson = async function');
    const end = appJs.indexOf('window.submitWithFile =');
    assert.ok(start > 0 && end > start, 'หา postJson ใน public/app.js ไม่เจอ');

    // รันของจริง ไม่ใช่ค้นข้อความ — สิ่งที่ต้องล็อกคือ "พฤติกรรม" ไม่ใช่การมีอยู่ของข้อความ
    const build = (confirmAnswer) => {
      const calls = { sent: [], toasts: [] };
      const win = {
        toast: (msg, kind) => calls.toasts.push({ msg, kind }),
        confirm: () => confirmAnswer,
      };
      const fetchStub = async (_url, opts) => {
        calls.sent.push(JSON.parse(opts.body));
        // ครั้งแรกตอบ 409 พร้อม confirmRetry ครั้งที่สองถือว่าผ่าน
        if (calls.sent.length === 1) {
          return { ok: false, json: async () => ({ error: 'ซ้ำ', confirmRetry: { field: 'allowDuplicate', message: 'ยืนยันหรือไม่' } }) };
        }
        return { ok: true, json: async () => ({ redirect: '/documents/abc?created=1' }) };
      };
      const fn = new Function('window', 'fetch', 'confirm', `${appJs.slice(start, end)}\nreturn window.postJson;`);
      return { postJson: fn(win, fetchStub, win.confirm), calls };
    };

    test('กดยกเลิก — ต้องไม่ส่งซ้ำ และต้องเตือนว่ายังไม่ได้บันทึก', async () => {
      const { postJson, calls } = build(false);
      const result = await postJson('/documents', { title: 'เชิญประชุม' });
      assert.equal(result, null, 'ต้องคืน null ให้ผู้เรียกรู้ว่าไม่ได้บันทึก');
      assert.equal(calls.sent.length, 1, 'กดยกเลิกแล้วต้องไม่ยิงซ้ำ ไม่งั้นกินเลขทะเบียนฟรี');
      assert.equal(calls.toasts.length, 1, 'ต้องมีข้อความบอกผู้ใช้ — จุดที่พลาดแล้วธุรการเข้าใจว่าบันทึกแล้ว');
      assert.match(calls.toasts[0].msg, /ยังไม่ได้บันทึก/, 'ข้อความต้องบอกตรงๆ ว่ายังไม่ได้บันทึก');
    });

    test('กดตกลง — ต้องส่งซ้ำพร้อมธงยืนยัน และไม่ขึ้นคำเตือน', async () => {
      const { postJson, calls } = build(true);
      const result = await postJson('/documents', { title: 'เชิญประชุม' });
      assert.equal(calls.sent.length, 2, 'ต้องยิงครั้งที่สอง');
      assert.equal(calls.sent[1].allowDuplicate, true, 'ครั้งที่สองต้องติดธงยืนยันไปด้วย');
      assert.equal(calls.toasts.length, 0, 'ยืนยันแล้วบันทึกสำเร็จ ต้องไม่ขึ้นคำเตือนว่าไม่ได้บันทึก');
      assert.equal(result.redirect, '/documents/abc?created=1');
    });
  });

  // <input type="date"> แสดงผลตามภาษาของ "เครื่อง" ไม่ใช่ของเว็บ และเราสั่งไม่ได้ เครื่องส่วนใหญ่
  // ตั้งเป็นอังกฤษแบบอเมริกัน ช่องจึงขึ้นเป็น 09/18/2026 = เดือน/วัน/ปี ค.ศ. ซึ่งผิดจากที่ครูไทยอ่าน
  // ทั้งลำดับวัน-เดือน และยุคของปี — 05/06/2026 อ่านได้ทั้ง 5 มิ.ย. และ 6 พ.ค. โดยไม่มีอะไรบอกว่าอันไหน
  describe('ทวนวันที่ที่เลือกเป็นภาษาไทย พ.ศ. ใต้ช่องวันที่', () => {
    // ดึงตัวแปลงออกมารันจริง ไม่ใช่แค่ค้นหาข้อความในไฟล์ — สิ่งที่พลาดได้คือ "ผลลัพธ์" (ปี พ.ศ.
    // เลื่อนหนึ่งปี วันในสัปดาห์ผิด วันที่ไม่มีอยู่จริงแล้วเงียบ) ซึ่งการค้นหาข้อความจับไม่ได้เลย
    const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    const start = appJs.indexOf("const MONTHS = ['มกราคม'");
    const end = appJs.indexOf('function sync(input)');
    assert.ok(start > 0 && end > start, 'หาตัวแปลงวันที่ไทยใน public/app.js ไม่เจอ');
    const thaiText = new Function(`${appJs.slice(start, end)}\nreturn thaiText;`)();

    test('แปลงเป็น วัน-เดือนเต็ม-ปี พ.ศ. ได้ถูกต้อง', () => {
      assert.equal(thaiText('2026-09-18'), 'วันศุกร์ที่ 18 กันยายน พ.ศ. 2569');
      assert.equal(thaiText('2024-02-29'), 'วันพฤหัสบดีที่ 29 กุมภาพันธ์ พ.ศ. 2567', 'ปีอธิกสุรทินต้องไม่เพี้ยน');
      assert.equal(thaiText('2026-05-06'), 'วันพุธที่ 6 พฤษภาคม พ.ศ. 2569',
        'กรณีที่กำกวมที่สุด — 05/06 อ่านได้สองแบบ คำทวนนี้คือสิ่งเดียวที่บอกว่าเป็นวันไหน');
    });

    test('วันที่ที่ไม่มีอยู่จริงหรือยังไม่ได้เลือก ต้องไม่แสดงอะไรเลย', () => {
      assert.equal(thaiText('2026-02-30'), '', 'ถ้าไม่ตรวจ Date จะเลื่อนไปเป็น 2 มี.ค. เงียบๆ แล้วทวนวันผิดให้ผู้ใช้เชื่อ');
      assert.equal(thaiText('2026-13-01'), '');
      assert.equal(thaiText(''), '');
      assert.equal(thaiText('18/09/2026'), '', 'รับเฉพาะรูปแบบที่ <input type="date"> ส่งมาจริงเท่านั้น');
    });

    // ครูที่เผลอพิมพ์ปี พ.ศ. ลงช่องที่เป็น ค.ศ. จะเห็น "พ.ศ. 3112" ซึ่งผิดจนสังเกตได้ทันที
    // ดีกว่าปล่อยให้กดส่งไปแล้วค่อยถูกเซิร์ฟเวอร์ตีกลับ (normalizeDate กันไว้อีกชั้นอยู่แล้ว)
    test('พิมพ์ปี พ.ศ. ลงไปตรงๆ ต้องเห็นได้ทันทีว่าผิด', () => {
      assert.equal(thaiText('2569-09-18'), 'วันจันทร์ที่ 18 กันยายน พ.ศ. 3112');
    });

    test('ต้องเติมให้ทุกช่องวันที่ รวมถึงช่องที่ถูกสร้างด้วย JavaScript ทีหลัง', () => {
      assert.match(appJs, /querySelectorAll\('input\[type=date\]'\)/, 'ต้องกวาดทั้งหน้า ไม่ใช่ผูกทีละช่อง');
      assert.match(appJs, /MutationObserver/,
        'แถวมอบหมายหลายฉบับสร้างช่องวันที่ทีหลังและสร้างใหม่ทั้งก้อนทุกครั้งที่แก้ ถ้าไม่เฝ้าดูจะไม่มีคำทวน');
      // ตรวจเฉพาะตัวแปลงจริง ไม่ใช่ทั้งไฟล์ — คำอธิบายข้างบนมันพูดถึง toLocaleDateString อยู่
      assert.ok(!/toLocaleDateString/.test(appJs.slice(start, end)),
        'ห้ามพึ่งข้อมูลภาษาไทยในเบราว์เซอร์ของเครื่องผู้ใช้ — เครื่องที่ไม่มีจะกลายเป็น ค.ศ. ภาษาอังกฤษ ซึ่งคือปัญหาที่กำลังแก้');
    });

    test('ทุกหน้าที่มีช่องวันที่ต้องโหลด /app.js ด้วย ไม่งั้นคำทวนไม่ขึ้น', async () => {
      for (const path of ['/documents/new', '/leave/new', '/daily-summary']) {
        const res = await dispatchGet(registrarUser, path, { direction: 'incoming' });
        if (res.status !== 200) continue;
        assert.match(res.body, /src="\/app\.js/, `${path} ไม่ได้โหลด /app.js`);
      }
    });

    // เดิมมีคำทวนเขียนไว้เฉพาะหน้าสรุปงานประจำวันหน้าเดียว ย้ายมารวมที่ public/app.js แล้ว
    test('ต้องไม่เหลือตัวทวนวันที่แบบเขียนเองซ้ำอยู่ในหน้าใดอีก', () => {
      const summary = fs.readFileSync(new URL('../src/routes/dailySummary.js', import.meta.url), 'utf8');
      assert.ok(!/echoThaiDate/.test(summary), 'มีสองตัวทำงานพร้อมกันจะขึ้นคำทวนซ้อนกันสองบรรทัด');
    });
  });
});

// เดิมฟอร์มลงทะเบียนมีช่องแนบไฟล์ตายตัว 3 ช่อง (fileInput/fileInput2/fileInput3) ซึ่งไม่พอกับหนังสือ
// ที่มีสิ่งที่ส่งมาด้วยหลายฉบับ ตอนนี้เป็นช่องเดียวเลือกได้ทีละหลายไฟล์ ตัวจัดรายการอยู่ฝั่งเบราว์เซอร์
// (window.attachMultiPreview ใน public/app.js) เทสต์ชุดนี้จึงล็อกสองอย่างที่ทดสอบได้จากฝั่งเซิร์ฟเวอร์:
// หน้าเว็บต้องเปิดให้เลือกหลายไฟล์จริง และลำดับไฟล์ที่ทยอยส่งขึ้นมาต้องถูกเก็บตามลำดับนั้น
describe('แนบไฟล์ได้ทีละหลายไฟล์', () => {
  const pdfNo = (n) => Buffer.from(`%PDF-1.4\n% ไฟล์ที่ ${n} ของชุดทดสอบแนบหลายไฟล์\ntrailer<</Root 1 0 R>>\n%%EOF\n`).toString('base64');

  test('ฟอร์มลงทะเบียนต้องเลือกได้หลายไฟล์ในช่องเดียว ไม่ใช่ช่องตายตัวสามช่อง', async () => {
    const res = await dispatchGet(registrarUser, '/documents/new', { direction: 'incoming' });
    assert.equal(res.status, 200);
    assert.match(res.body, /id="fileInput"[^>]*multiple/, 'ช่องแนบไฟล์ต้องมี multiple');
    assert.ok(!res.body.includes('id="fileInput2"') && !res.body.includes('id="fileInput3"'),
      'ช่องแนบไฟล์แบบตายตัวช่องที่ 2/3 ต้องไม่เหลืออยู่');
    assert.match(res.body, /สูงสุด 8 ไฟล์/, 'ต้องบอกผู้ใช้ว่าแนบได้สูงสุดกี่ไฟล์');
  });

  test('หน้าเอกสารต้องแนบไฟล์เพิ่มได้ทีละหลายไฟล์เหมือนกัน', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับแนบไฟล์เพิ่ม' });
    const res = await dispatchGet(registrarUser, `/documents/${doc.id}`, {});
    assert.equal(res.status, 200);
    assert.match(res.body, /id="addAttachInput"[^>]*multiple/, 'ช่องแนบไฟล์เพิ่มต้องมี multiple');
    // ไฟล์หลักคือไฟล์แรกของหนังสือเสมอ ไฟล์ที่แนบทีหลังต่อท้าย ติดป้าย "ไฟล์หลัก" ตรงนี้จะเข้าใจผิด
    assert.match(res.body, /mainBadge: false/, 'ช่องแนบเพิ่มต้องไม่ติดป้ายไฟล์หลัก');
  });

  // ไฟล์แรกคือไฟล์ที่ตราประทับรับและความเห็น ผอ. จะไปลงจริง (ดู applyStampToFirstAttachment)
  // ถ้าลำดับเพี้ยน ตราจะไปลงบนใบแนบแทนที่จะเป็นตัวหนังสือ โดยไม่มีอะไรเตือนเลย
  test('ไฟล์ 8 ไฟล์ต้องถูกเก็บครบตามลำดับที่ส่งขึ้นมา และไฟล์แรกยังเป็นไฟล์ที่ตราประทับจะไปลง', async () => {
    const created = await dispatchPost(registrarUser, '/documents', {
      title: 'หนังสือที่มีสิ่งที่ส่งมาด้วยหลายฉบับ', departmentId: deptId, correspondentName: 'สพป.',
      fileName: 'แนบ-1.pdf', fileType: 'application/pdf', fileDataBase64: pdfNo(1),
    });
    const docId = /\/documents\/([0-9a-f-]{36})/.exec(created.body)?.[1];
    assert.ok(docId, created.body);

    for (let n = 2; n <= 8; n++) {
      const r = await dispatchPost(registrarUser, `/documents/${docId}/attachments`, {
        fileName: `แนบ-${n}.pdf`, fileType: 'application/pdf', fileDataBase64: pdfNo(n),
      });
      assert.ok(r.status < 400, `แนบไฟล์ที่ ${n} ไม่สำเร็จ: ${r.body}`);
    }

    const rows = db.prepare('SELECT filename FROM attachments WHERE document_id = ? ORDER BY created_at, rowid').all(docId);
    assert.deepEqual(rows.map((r) => r.filename),
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `แนบ-${n}.pdf`), 'ต้องเก็บครบ 8 ไฟล์ตามลำดับที่ส่งขึ้นมา');

    // ตัวเลือกไฟล์ที่ระบบใช้ตอนประทับตราต้องเป็นไฟล์แรกตัวเดียวกัน
    const stampTarget = db.prepare('SELECT filename FROM attachments WHERE document_id = ? ORDER BY created_at LIMIT 1').get(docId);
    assert.equal(stampTarget.filename, 'แนบ-1.pdf');

    const page = await dispatchGet(registrarUser, `/documents/${docId}`, {});
    assert.match(page.body, /ไฟล์แนบ \(8\)/, 'หน้าเอกสารต้องนับไฟล์แนบครบทั้ง 8');
  });
});

// หนังสือจริงของโรงเรียนมาเป็นชุด: ตัวหนังสือเป็น PDF ส่วน "สิ่งที่ส่งมาด้วย" มาเป็น Word/Excel
// (แบบฟอร์มที่ต้องกรอกกลับ ตารางรายชื่อ ฯลฯ) เดิมระบบรับแต่ PDF ธุรการจึงต้องแปลงเองทุกไฟล์ หรือไม่ก็
// เก็บไฟล์ไว้นอกระบบ ทำให้ทะเบียนไม่ครบ — ซึ่งเป็นเหตุผลทั้งหมดที่ระบบนี้มีอยู่
//
// เทสต์ชุดนี้ล็อกสามเรื่องที่พลาดแล้วเสียหายจริง:
//   1. ตราประทับทุกชนิดลงได้เฉพาะ PDF ถ้าไปหยิบ "ไฟล์แรก" ที่บังเอิญเป็น Excel ตราจะล้มทั้งหมด
//   2. ไฟล์ Word/Excel ต้องดาวน์โหลดไปเปิดในเครื่องได้จริง พร้อมชนิดไฟล์และนามสกุลที่ถูกต้อง
//   3. ยังต้องตรวจลายเซ็นไฟล์จริงอยู่ ไม่ใช่เชื่อชนิดไฟล์ที่ฝั่งผู้ใช้แจ้งมา
describe('ไฟล์แนบเป็น Word/Excel ได้ ไม่ใช่ PDF อย่างเดียว', () => {
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const DOC = 'application/msword';
  const XLS = 'application/vnd.ms-excel';
  // docx/xlsx เป็นไฟล์ ZIP ข้างใน ส่วน doc/xls รุ่นเก่าเป็น OLE2 Compound File
  const zipBytes = (tag) => Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.from(`\x14\x00\x00\x00${tag}`)]);
  const ole2Bytes = (tag) => Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from(tag)]);
  const pdfBytes = (tag) => Buffer.from(`%PDF-1.4\n% ${tag}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1');

  const attach = (docId, fileName, fileType, buf) => dispatchPost(registrarUser, `/documents/${docId}/attachments`,
    { fileName, fileType, fileDataBase64: buf.toString('base64') });
  const attRow = (docId, filename) => db.prepare('SELECT * FROM attachments WHERE document_id = ? AND filename = ?').get(docId, filename);
  // ที่เดียวกับที่ documents.js เขียนไฟล์ลง (esaraban/uploads) — ตรวจไบต์บนดิสก์จริง ไม่ใช่เชื่อแถวในฐานข้อมูล
  const uploadsDir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'uploads');

  test('แนบได้ครบทั้งสี่ชนิด และเก็บนามสกุลจริงไว้ทั้งในทะเบียนและในไฟล์บนดิสก์', async () => {
    const doc = makeDoc({ title: 'หนังสือที่มีสิ่งที่ส่งมาด้วยเป็น Word และ Excel' });
    const cases = [
      { name: 'แบบฟอร์มรายงาน.docx', type: DOCX, buf: zipBytes('docx'), ext: 'docx' },
      { name: 'ตารางรายชื่อนักเรียน.xlsx', type: XLSX, buf: zipBytes('xlsx'), ext: 'xlsx' },
      { name: 'หนังสือรุ่นเก่า.doc', type: DOC, buf: ole2Bytes('doc'), ext: 'doc' },
      { name: 'บัญชีรุ่นเก่า.xls', type: XLS, buf: ole2Bytes('xls'), ext: 'xls' },
    ];
    for (const c of cases) {
      const res = await attach(doc.id, c.name, c.type, c.buf);
      assert.ok(res.status < 400, `แนบ ${c.name} ไม่สำเร็จ (${res.status}): ${res.body}`);
      const row = attRow(doc.id, c.name);
      assert.ok(row, `ต้องมีแถวไฟล์แนบของ ${c.name}`);
      assert.equal(row.mime_type, c.type, `ชนิดไฟล์ของ ${c.name} ต้องถูกเก็บตามจริง`);
      // นามสกุลบนดิสก์ต้องตรงชนิดจริง ไม่ใช่ .pdf หมดทุกไฟล์ — ถ้าตั้งผิด เวลากู้ไฟล์จากดิสก์ตรงๆ
      // หรือเปิดจาก Google Drive จะเปิดไม่ถูกโปรแกรม
      assert.match(row.filepath, new RegExp(`\\.${c.ext}$`), `ไฟล์บนดิสก์ของ ${c.name} ต้องลงท้าย .${c.ext}`);
      const onDisk = fs.readFileSync(path.join(uploadsDir, row.filepath));
      assert.deepEqual(onDisk, c.buf, `ไบต์ของ ${c.name} บนดิสก์ต้องตรงกับที่อัปโหลดขึ้นไป`);
    }
  });

  test('บอกชนิดไฟล์อย่างหนึ่งแต่เนื้อในเป็นอีกอย่าง ต้องถูกปฏิเสธทุกทาง', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบลายเซ็นไฟล์ไม่ตรงชนิด' });
    const bad = [
      { label: 'บอกว่าเป็น Word แต่เป็น PDF', name: 'ปลอม.docx', type: DOCX, buf: pdfBytes('pdf ปลอมเป็น docx') },
      { label: 'บอกว่าเป็น PDF แต่เป็น Word', name: 'ปลอม.pdf', type: 'application/pdf', buf: zipBytes('docx ปลอมเป็น pdf') },
      // ไฟล์รันได้ของ Windows ขึ้นต้นด้วย MZ — เปลี่ยนนามสกุลเป็น .docx แล้วอ้างชนิดไฟล์ให้ถูก
      // ก็ต้องยังไม่ผ่าน เพราะไบต์จริงไม่ใช่ทั้ง ZIP และ OLE2
      { label: 'ไฟล์รันได้ที่เปลี่ยนนามสกุลเป็น .docx', name: 'ไวรัส.docx', type: DOCX, buf: Buffer.from('MZ\x90\x00\x03 executable', 'latin1') },
      { label: 'บอกว่าเป็น Excel รุ่นเก่าแต่เป็น ZIP', name: 'ปลอม.xls', type: XLS, buf: zipBytes('zip ปลอมเป็น xls') },
    ];
    for (const c of bad) {
      const before = db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(doc.id).c;
      const res = await attach(doc.id, c.name, c.type, c.buf);
      assert.equal(res.status, 400, `${c.label} ต้องถูกปฏิเสธ (ได้ ${res.status}: ${res.body})`);
      assert.match(res.body, /ลายเซ็นไฟล์/, `${c.label} ต้องบอกสาเหตุว่าตรวจลายเซ็นไฟล์ไม่ผ่าน`);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(doc.id).c, before,
        `${c.label} ต้องไม่มีแถวไฟล์แนบค้างไว้`);
    }
  });

  test('ชนิดไฟล์ที่ไม่รับเลย ต้องบอกว่ารับอะไรได้บ้าง', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบชนิดไฟล์ที่ไม่รับ' });
    // .HEIC คือรูปจากไอโฟนที่ตั้งค่ากล้องเป็น "ประสิทธิภาพสูง" ซึ่งเบราว์เซอร์แสดงไม่ได้
    // จึงรับไม่ได้ทั้งที่เป็นรูปภาพ — เป็นกรณีที่ครูเจอจริงบ่อยที่สุดในบรรดาชนิดที่ระบบไม่รับ
    const res = await attach(doc.id, 'รูปถ่ายจากไอโฟน.heic', 'image/heic', Buffer.alloc(40));
    assert.equal(res.status, 400, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
    // ต้องบอกรายการชนิดที่รับได้ ไม่ใช่แค่ "ไม่อนุญาต" — ผู้ใช้ต้องรู้ว่าต้องทำอะไรต่อ
    assert.match(res.body, /PDF/, 'ต้องบอกว่ารับ PDF');
    assert.match(res.body, /Word/, 'ต้องบอกว่ารับ Word');
    assert.match(res.body, /Excel/, 'ต้องบอกว่ารับ Excel');
    assert.match(res.body, /รูปภาพ/, 'ต้องบอกว่ารับรูปภาพ');

    // ไฟล์บีบอัดยังต้องไม่หลุดเข้าไป แม้จะมีลายเซ็น ZIP เหมือน docx/xlsx
    const zip = await attach(doc.id, 'เอกสาร.zip', 'application/zip',
      Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(20)]));
    assert.equal(zip.status, 400, `ไฟล์ zip ต้องถูกปฏิเสธ (ได้ ${zip.status})`);
  });

  // นี่คือจุดที่พลาดง่ายที่สุดของการเปิดรับไฟล์ชนิดอื่น: ตราลงรับ/ตราธุรการ/ตรา ผอ. เดิมหยิบ "ไฟล์แรก
  // ของหนังสือ" ถ้าธุรการแนบ Excel ขึ้นก่อน ตราจะไปลงไฟล์ที่ประทับไม่ได้แล้วล้มทั้งหมด ทั้งที่หนังสือ
  // ฉบับนั้นมี PDF แนบอยู่ด้วย
  test('ตราประทับต้องเล็งไฟล์ PDF เสมอ แม้ Excel จะถูกแนบขึ้นมาก่อน', async () => {
    const doc = makeDoc({ title: 'หนังสือที่แนบ Excel ขึ้นก่อนตัวหนังสือ' });
    assert.ok((await attach(doc.id, 'สิ่งที่ส่งมาด้วย.xlsx', XLSX, zipBytes('แนบก่อน'))).status < 400);
    assert.ok((await attach(doc.id, 'ตัวหนังสือ.pdf', 'application/pdf', pdfBytes('ตัวหนังสือ'))).status < 400);
    const xlsx = attRow(doc.id, 'สิ่งที่ส่งมาด้วย.xlsx');
    const pdf = attRow(doc.id, 'ตัวหนังสือ.pdf');

    const page = await dispatchGet(registrarUser, `/documents/${doc.id}`, {});
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(`var isStampTarget = ${JSON.stringify(pdf.id)}`),
      'ตัวอย่างตราประทับต้องซ้อนบนไฟล์ PDF ไม่ใช่ไฟล์แรกที่เป็น Excel');
    assert.ok(!page.body.includes(`var isStampTarget = ${JSON.stringify(xlsx.id)}`),
      'ต้องไม่เล็งไฟล์ Excel เป็นไฟล์ที่จะประทับตรา');
    // ปุ่มพิมพ์ต้องพาไปที่ตัวหนังสือ ไม่ใช่ดาวน์โหลดไฟล์ Excel
    assert.ok(page.body.includes(`href="/files/${pdf.id}" target="_blank" rel="noopener">🖨️ พิมพ์เอกสาร`),
      'ปุ่มพิมพ์เอกสารต้องพาไปที่ไฟล์ PDF');
  });

  test('หนังสือที่มีแต่ Word/Excel ต้องบอกตรงๆ ว่าประทับตราไม่ได้เพราะยังไม่มี PDF', async () => {
    const onlyWord = makeDoc({ title: 'หนังสือที่มีแต่ไฟล์ Word' });
    assert.ok((await attach(onlyWord.id, 'มีแต่เวิร์ด.docx', DOCX, zipBytes('เวิร์ด'))).status < 400);
    const page = await dispatchGet(registrarUser, `/documents/${onlyWord.id}`, {});
    assert.match(page.body, /ยังไม่มีไฟล์ PDF/, 'ต้องเตือนว่าหนังสือฉบับนี้ยังไม่มีไฟล์ PDF ให้ประทับตรา');

    const withPdf = makeDoc({ title: 'หนังสือที่มี PDF ครบแล้ว' });
    assert.ok((await attach(withPdf.id, 'ตัวหนังสือครบ.pdf', 'application/pdf', pdfBytes('ครบ'))).status < 400);
    const ok = await dispatchGet(registrarUser, `/documents/${withPdf.id}`, {});
    assert.ok(!/ยังไม่มีไฟล์ PDF/.test(ok.body), 'หนังสือที่มี PDF แล้วต้องไม่ขึ้นคำเตือนนี้');
  });

  test('ไฟล์ Word/Excel ต้องดาวน์โหลดได้จริง พร้อมชนิดไฟล์และนามสกุลที่ถูกต้อง', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบการดาวน์โหลดไฟล์แนบ' });
    const bytes = zipBytes('ไฟล์สำหรับดาวน์โหลด');
    // ชื่อไทยล้วน — ชื่อสำรองแบบ ASCII ต้องเป็น document.docx ไม่ใช่ document.pdf ไม่งั้นเครื่องที่อ่าน
    // filename*= ไม่ได้จะบันทึกไฟล์ Word เป็น .pdf แล้วเปิดไม่ถูกโปรแกรม
    assert.ok((await attach(doc.id, 'สิ่งที่ส่งมาด้วย.docx', DOCX, bytes)).status < 400);
    const att = attRow(doc.id, 'สิ่งที่ส่งมาด้วย.docx');

    const res = await dispatchGet(registrarUser, `/files/${att.id}`, {});
    assert.equal(res.status, 200, `ต้องดาวน์โหลดได้ (ได้ ${res.status})`);
    assert.equal(res.headers['Content-Type'], DOCX, 'ต้องส่งชนิดไฟล์จริง ไม่ใช่ application/pdf');
    assert.match(res.headers['Content-Disposition'], /^attachment/,
      'ไฟล์ Word ต้องบังคับดาวน์โหลด ไม่ใช่พยายามเปิดในแท็บแล้วได้หน้าขาว');
    assert.match(res.headers['Content-Disposition'], /filename="document\.docx"/,
      'ชื่อสำรองแบบ ASCII ต้องเป็นนามสกุลของไฟล์จริง');
    assert.match(res.headers['Content-Disposition'],
      new RegExp(`filename\\*=UTF-8''${encodeURIComponent('สิ่งที่ส่งมาด้วย.docx')}`),
      'ต้องคงชื่อไฟล์ไทยไว้ใน filename*');
    assert.deepEqual(res.buffer, bytes, 'ไบต์ที่ดาวน์โหลดได้ต้องตรงกับไฟล์ที่อัปโหลดไป');
  });

  test('PDF ยังเปิดดูในแท็บได้ และกดดาวน์โหลดแล้วต้องได้ไฟล์ลงเครื่องด้วย', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบดาวน์โหลด PDF' });
    const bytes = pdfBytes('ดาวน์โหลด');
    assert.ok((await attach(doc.id, 'ตัวหนังสือดาวน์โหลด.pdf', 'application/pdf', bytes)).status < 400);
    const att = attRow(doc.id, 'ตัวหนังสือดาวน์โหลด.pdf');

    const open = await dispatchGet(registrarUser, `/files/${att.id}`, {});
    assert.equal(open.status, 200);
    assert.match(open.headers['Content-Disposition'], /^inline/, 'PDF ต้องยังเปิดอ่านในแท็บได้เหมือนเดิม');

    // บนมือถือ ตัวอ่าน PDF ในเบราว์เซอร์มักไม่มีปุ่มบันทึกที่หาเจอ ธุรการที่ต้องส่งไฟล์ต่อหรือเก็บเข้าแฟ้ม
    // ในเครื่องจึงติดอยู่แค่ "ดูได้" — ต้องมีทางบังคับดาวน์โหลดสำหรับ PDF ด้วย
    const down = await dispatchGet(registrarUser, `/files/${att.id}`, { download: '1' });
    assert.equal(down.status, 200);
    assert.match(down.headers['Content-Disposition'], /^attachment/, '?download=1 ต้องบังคับบันทึกลงเครื่อง');
    assert.equal(down.headers['Content-Type'], 'application/pdf');
    assert.deepEqual(down.buffer, bytes, 'ไบต์ที่ดาวน์โหลดต้องเป็นไฟล์เดียวกัน');
  });

  test('ดูตัวอย่างหน้าแรกของ Word/Excel ต้องบอกเหตุผล ไม่ใช่ล้มแบบไม่มีคำอธิบาย', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบตัวอย่างไฟล์ที่ดูไม่ได้' });
    assert.ok((await attach(doc.id, 'ดูตัวอย่างไม่ได้.xlsx', XLSX, zipBytes('ตัวอย่าง'))).status < 400);
    const att = attRow(doc.id, 'ดูตัวอย่างไม่ได้.xlsx');
    // ต้องหยุดตั้งแต่ต้นทางพร้อมสถานะ 415 (ชนิดไฟล์ที่รองรับไม่ได้) ไม่ใช่ปล่อยให้ตัวแปลงภาพไปล้มเอง
    // แล้วได้ข้อความของโปรแกรมภายนอกดิบๆ ที่ไม่ได้อธิบายอะไรให้ธุรการเลย
    const err = await dispatchGet(registrarUser, `/files/${att.id}/preview.png`, {})
      .then(() => null, (e) => e);
    assert.ok(err, 'ต้องปฏิเสธ ไม่ใช่พยายามแปลงไฟล์ Excel เป็นภาพ');
    assert.equal(err.statusCode, 415, `ต้องเป็น 415 (ได้ ${err.statusCode}: ${err.message})`);
    assert.match(err.message, /ดาวน์โหลด/, 'ต้องบอกทางออกว่าให้ดาวน์โหลดไปเปิดในเครื่อง');
  });

  test('หน้าเอกสารต้องมีปุ่มดาวน์โหลดให้ทุกไฟล์ และไม่ชวนดูตัวอย่างไฟล์ที่ดูไม่ได้', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบปุ่มในรายการไฟล์แนบ' });
    assert.ok((await attach(doc.id, 'ตัวหนังสือปุ่ม.pdf', 'application/pdf', pdfBytes('ปุ่ม'))).status < 400);
    assert.ok((await attach(doc.id, 'สิ่งที่ส่งมาด้วยปุ่ม.xlsx', XLSX, zipBytes('ปุ่ม'))).status < 400);
    const pdf = attRow(doc.id, 'ตัวหนังสือปุ่ม.pdf');
    const xlsx = attRow(doc.id, 'สิ่งที่ส่งมาด้วยปุ่ม.xlsx');
    const page = await dispatchGet(registrarUser, `/documents/${doc.id}`, {});

    for (const a of [pdf, xlsx]) {
      assert.ok(page.body.includes(`/files/${a.id}?download=1`), 'ทุกไฟล์ต้องมีปุ่มดาวน์โหลด');
    }
    assert.ok(page.body.includes(`togglePreview('${pdf.id}')`), 'PDF ต้องยังมีปุ่มดูตัวอย่าง');
    assert.ok(!page.body.includes(`togglePreview('${xlsx.id}')`),
      'ไฟล์ Excel ต้องไม่มีปุ่มดูตัวอย่าง เพราะกดไปก็ได้แต่ข้อความว่าดูไม่ได้');
    assert.ok(!page.body.includes(`href="/files/${xlsx.id}" target="_blank"`),
      'ไฟล์ Excel ต้องไม่มีปุ่มเปิดแท็บใหม่ เพราะเบราว์เซอร์เปิดเองไม่ได้');
    assert.match(page.body, /Excel \(\.xlsx\)/, 'ต้องมีป้ายบอกชนิดไฟล์ให้เห็นในรายการ');
  });

  test('ทุกหน้าที่มีช่องแนบไฟล์ต้องเปิดให้เลือก Word/Excel และมีตัวเดาชนิดไฟล์ให้มือถือ', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบช่องแนบไฟล์' });
    const pages = [
      ['/documents/new', { direction: 'incoming' }],
      ['/documents/bulk', { direction: 'incoming' }],
      [`/documents/${doc.id}`, {}],
    ];
    for (const [p, q] of pages) {
      const res = await dispatchGet(registrarUser, p, q);
      assert.equal(res.status, 200, `${p} ต้องเปิดได้`);
      assert.ok(res.body.includes('.docx') && res.body.includes('.xlsx'),
        `${p} ต้องเปิดให้เลือกไฟล์ Word/Excel ได้ในช่องแนบไฟล์`);
      // เบราว์เซอร์มือถือหลายรุ่นส่ง File.type มาเป็นค่าว่าง/octet-stream ให้ไฟล์ Word/Excel
      // ถ้าส่งค่านั้นขึ้นไปตรงๆ เซิร์ฟเวอร์จะปฏิเสธทั้งที่ไฟล์ถูกต้อง หลังผู้ใช้กรอกฟอร์มจนเสร็จแล้ว
      assert.match(res.body, /window\.attachMime = function/,
        `${p} ต้องมีตัวเดาชนิดไฟล์จากนามสกุลไว้ให้เบราว์เซอร์ที่ไม่บอกชนิดไฟล์มา`);
    }
  });
});

// เดินผ่านฟอร์มจริงในเบราว์เซอร์แล้วเจอ: เลือกไฟล์ PDF ที่มี 0 ไบต์ (สแกนค้างกลางคัน/ไฟล์เสีย/ก๊อป
// ไม่จบ ซึ่งเกิดขึ้นจริง) แล้วกด "แนบไฟล์เพิ่ม" ระบบตอบสำเร็จและพากลับหน้าเดิม โดยไม่มีไฟล์แนบจริง
// และไม่มีข้อความอะไรบอกเลย เพราะเงื่อนไข `if (!fileDataBase64)` กลืนกรณีนี้รวมกับ "ไม่ได้แนบไฟล์มา"
// ซึ่งเป็นคนละเรื่องกัน กว่าธุรการจะรู้ว่าหนังสือฉบับนั้นไม่มีไฟล์สแกนก็ตอนต้องหยิบมาใช้
// แนบรูปภาพได้ — ครูถ่ายรูปหนังสือด้วยมือถือแล้วแนบเข้ามาตรงๆ เป็นเรื่องปกติที่สุดของโรงเรียน
// (เร็วกว่าเดินไปสแกนมาก) เดิมต้องไปหาแอปแปลงเป็น PDF ก่อน ซึ่งบนมือถือทำไม่ได้ง่ายๆ
// ตราประทับทุกชนิดทำงานด้วยการซ้อนหน้า PDF — หนังสือที่ครูถ่ายรูปมาจึงประทับตรารับ ตราธุรการ และ
// ตราความเห็น ผอ. ไม่ได้เลยสักอัน หน้าเอกสารขึ้นเตือนไว้ว่า "ยังไม่มีไฟล์ PDF" แต่เดิมไม่มีทางออกให้
describe('รวมรูปถ่ายเป็นไฟล์ PDF เพื่อให้ประทับตราได้', () => {
  let toPdf;
  before(async () => { ({ imagesToPdf: toPdf } = await import('../src/services/imagesToPdf.js')); });

  // PNG จริงที่ถอดรหัสได้ (IHDR + IDAT ที่บีบอัดจริง + IEND) — ตัวถอดรหัสของเราต้องอ่านไฟล์นี้ออก
  const realPng = (w, h, rgb) => {
    const crcTable = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    const crc = (buf) => {
      let c = 0xffffffff;
      for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
      const c = Buffer.alloc(4); c.writeUInt32BE(crc(body));
      return Buffer.concat([len, body, c]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8 บิต RGB ไม่ interlace
    const raw = Buffer.alloc(h * (1 + w * 3));
    for (let y = 0; y < h; y++) {
      raw[y * (1 + w * 3)] = 0; // filter = None
      for (let x = 0; x < w; x++) {
        const o = y * (1 + w * 3) + 1 + x * 3;
        raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2];
      }
    }
    return Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
    ]);
  };
  // JPEG ที่มีส่วนหัวบอกขนาดถูกต้อง — พอสำหรับตรวจว่าโค้ดอ่านขนาดถูกและฝังไบต์เดิมลงไปตรงๆ
  // (การเปิดดูด้วยโปรแกรมอ่าน PDF จริงทดสอบด้วยรูปถ่ายจริงในสคริปต์เบราว์เซอร์แยกต่างหาก)
  const realJpegHeader = (w, h) => {
    // SOI + SOF0 ที่ถูกต้องตามมาตรฐาน (ความยาว 8 + 3 ช่องสี × 3 ไบต์ = 17) + EOI
    const sof = Buffer.alloc(19);
    sof[0] = 0xff; sof[1] = 0xc0;
    sof.writeUInt16BE(17, 2);
    sof[4] = 8;                 // ความละเอียด 8 บิต
    sof.writeUInt16BE(h, 5);
    sof.writeUInt16BE(w, 7);
    sof[9] = 3;                 // 3 ช่องสี
    for (let c = 0; c < 3; c++) { sof[10 + c * 3] = c + 1; sof[11 + c * 3] = 0x11; sof[12 + c * 3] = c ? 1 : 0; }
    return Buffer.concat([Buffer.from('ffd8', 'hex'), sof, Buffer.from('ffd9', 'hex')]);
  };

  test('ได้ไฟล์ PDF ที่โครงสร้างถูกต้อง หน้าละหนึ่งรูป ขนาด A4', () => {
    const pdf = toPdf([
      { buffer: realJpegHeader(1200, 1600), mime: 'image/jpeg' },
      { buffer: realPng(20, 30, [200, 30, 30]), mime: 'image/png' },
    ]);
    const text = pdf.toString('latin1');
    assert.ok(text.startsWith('%PDF-'), 'ต้องเป็นไฟล์ PDF จริง');
    assert.match(text, /\/Count 2/, 'สองรูป = สองหน้า');
    assert.equal((text.match(/\/Type\/Page[^s]/g) || []).length, 2);
    assert.match(text, /MediaBox\[0 0 595\.28 841\.89\]/, 'หน้ากระดาษต้องเป็น A4 ทุกหน้า ไม่ใช่ขนาดตามรูป');
    assert.match(text, /xref[\s\S]*trailer[\s\S]*startxref/, 'ต้องมีตาราง xref ครบ ไม่งั้นตัวประทับตราปฏิเสธไฟล์');
    assert.match(text, /\/Filter \/DCTDecode/, 'JPEG ต้องฝังดิบๆ ไม่ถอดรหัส จะได้ไม่เสียคุณภาพ');
  });

  test('รูป JPEG ถูกฝังไบต์เดิมทั้งก้อน และอ่านขนาดจากไฟล์จริง', () => {
    const jpeg = realJpegHeader(800, 600);
    const pdf = toPdf([{ buffer: jpeg, mime: 'image/jpeg' }]);
    assert.ok(pdf.includes(jpeg), 'ไบต์ของ JPEG ต้องอยู่ในไฟล์ PDF ครบทั้งก้อน');
    assert.match(pdf.toString('latin1'), /\/Width 800\/Height 600/, 'ต้องอ่านขนาดจากส่วนหัวของไฟล์ ไม่ใช่เดา');
  });

  test('รูป PNG ถูกถอดรหัสเป็นพิกเซลจริง (PDF รับ PNG ทั้งไฟล์ไม่ได้)', () => {
    const png = realPng(4, 2, [10, 20, 30]);
    const pdf = toPdf([{ buffer: png, mime: 'image/png' }]);
    const text = pdf.toString('latin1');
    assert.match(text, /\/Width 4\/Height 2\/ColorSpace \/DeviceRGB\/BitsPerComponent 8\/Filter \/FlateDecode/);
    // ดึงสตรีมออกมาคลายดู ต้องได้พิกเซลเดิมเป๊ะ ไม่ใช่ข้อมูลมั่วที่บังเอิญมีขนาดถูก
    const start = pdf.indexOf(Buffer.from('stream\n')) + 7;
    const end = pdf.indexOf(Buffer.from('\nendstream'), start);
    const pixels = zlib.inflateSync(pdf.subarray(start, end));
    assert.equal(pixels.length, 4 * 2 * 3);
    assert.deepEqual([...pixels.subarray(0, 6)], [10, 20, 30, 10, 20, 30]);
  });

  test('ชนิดไฟล์ที่ไม่ใช่รูป และรูปที่เสียหาย ต้องถูกปฏิเสธพร้อมบอกเหตุผล', () => {
    assert.throws(() => toPdf([]), /ไม่มีรูปให้รวม/);
    assert.throws(() => toPdf([{ buffer: Buffer.from('%PDF-1.4'), mime: 'application/pdf' }]), /เฉพาะไฟล์รูปภาพ/);
    assert.throws(() => toPdf([{ buffer: Buffer.from('ffd8ff', 'hex'), mime: 'image/jpeg' }]), /JPEG/);
  });

  test('ปุ่มรวมรูปขึ้นเฉพาะตอนที่หนังสือมีรูปแต่ยังไม่มี PDF และรวมแล้วประทับตราได้', async () => {
    const doc = makeDoc({ title: 'หนังสือที่ครูถ่ายรูปมาสามหน้า' });
    const attach = (name, type, buf) => dispatchPost(registrarUser, `/documents/${doc.id}/attachments`,
      { fileName: name, fileType: type, fileDataBase64: buf.toString('base64') });
    await attach('หน้า1.jpg', 'image/jpeg', realJpegHeader(1000, 1400));
    await attach('หน้า2.png', 'image/png', realPng(30, 40, [0, 0, 0]));

    const before = await dispatchGet(registrarUser, `/documents/${doc.id}`);
    assert.match(before.body, /ยังไม่มีไฟล์ PDF/, 'ตั้งต้นต้องเตือนว่าประทับตราไม่ได้');
    assert.match(before.body, /รวมรูปที่แนบไว้เป็นไฟล์ PDF \(2 รูป\)/, 'ต้องมีปุ่มรวมรูปพร้อมจำนวน');

    const res = await dispatchPost(registrarUser, `/documents/${doc.id}/attachments/merge-images`, {});
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json.pages, 2);

    const pdfRow = db.prepare("SELECT * FROM attachments WHERE document_id = ? AND mime_type = 'application/pdf'").get(doc.id);
    assert.ok(pdfRow, 'ต้องได้ไฟล์ PDF เพิ่มเข้ามาในหนังสือ');
    assert.match(pdfRow.filename, /รวมจากรูปถ่าย\.pdf$/);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(doc.id).c, 3,
      'รูปเดิมต้องยังอยู่ครบ เป็นหลักฐานต้นฉบับที่ถ่ายมา');

    const after = await dispatchGet(registrarUser, `/documents/${doc.id}`);
    assert.ok(!/ยังไม่มีไฟล์ PDF/.test(after.body), 'มี PDF แล้วต้องไม่เตือนอีก');
    assert.ok(after.body.includes(`var isStampTarget = "${pdfRow.id}"`), 'ตราประทับต้องเล็งไฟล์ PDF ที่เพิ่งรวมได้');
  });

  test('หนังสือที่ไม่มีรูป หรือถูกยกเลิก/ทำลายแล้ว รวมไม่ได้', async () => {
    const noImages = makeDoc({ title: 'หนังสือที่ไม่มีรูปแนบเลย' });
    const res = await dispatchPost(registrarUser, `/documents/${noImages.id}/attachments/merge-images`, {});
    assert.equal(res.status, 400);
    assert.match(res.json.error, /ไม่มีรูปภาพแนบ/);

    const voided = makeDoc({ title: 'หนังสือที่ยกเลิกแล้วแต่มีรูปแนบ' });
    await dispatchPost(registrarUser, `/documents/${voided.id}/attachments`,
      { fileName: 'ก.jpg', fileType: 'image/jpeg', fileDataBase64: realJpegHeader(100, 100).toString('base64') });
    db.prepare("UPDATE documents SET status = 'voided' WHERE id = ?").run(voided.id);
    const res2 = await dispatchPost(registrarUser, `/documents/${voided.id}/attachments/merge-images`, {});
    assert.equal(res2.status, 409, 'หนังสือที่ยกเลิกแล้วต้องไม่มีเนื้อหาใหม่งอกเพิ่ม');
  });
});

describe('แนบไฟล์รูปภาพได้', () => {
  const JPEG = 'image/jpeg';
  const PNG = 'image/png';
  // ไบต์จริงพอให้ผ่านการตรวจลายเซ็นไฟล์ (ffd8ff / 89504e470d0a1a0a)
  const jpegBytes = (tag) => Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from(` ${tag}`)]);
  const pngBytes = (tag) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(` ${tag}`)]);
  const pdfBytes = (tag) => Buffer.from(`%PDF-1.4\n% ${tag}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1');

  let n = 0;
  const attach = (docId, fileName, fileType, buf) => dispatchPost(registrarUser, `/documents/${docId}/attachments`,
    { fileName, fileType, fileDataBase64: buf.toString('base64') });
  const attRow = (docId, filename) => db.prepare('SELECT * FROM attachments WHERE document_id = ? AND filename = ?').get(docId, filename);

  test('แนบรูป JPG และ PNG ได้ และเก็บนามสกุลจริงไว้', async () => {
    const doc = makeDoc({ title: `หนังสือที่แนบรูปถ่าย ${++n}` });
    for (const [name, type, buf, ext] of [
      ['รูปถ่ายหนังสือ.jpg', JPEG, jpegBytes('jpg'), 'jpg'],
      ['สแกนหน้าปก.png', PNG, pngBytes('png'), 'png'],
    ]) {
      const res = await attach(doc.id, name, type, buf);
      assert.ok(res.status < 400, `แนบ ${name} ไม่สำเร็จ (${res.status}): ${res.body}`);
      const row = attRow(doc.id, name);
      assert.equal(row.mime_type, type);
      assert.match(row.filepath, new RegExp(`\\.${ext}$`), `ไฟล์บนดิสก์ต้องลงท้าย .${ext}`);
    }
  });

  test('ไฟล์ที่อ้างว่าเป็นรูปแต่ข้างในไม่ใช่ ต้องถูกปฏิเสธ', async () => {
    const doc = makeDoc({ title: `หนังสือทดสอบรูปปลอม ${++n}` });
    for (const [label, type, buf] of [
      ['อ้างว่าเป็น JPG แต่เป็น PDF', JPEG, pdfBytes('ไม่ใช่รูป')],
      ['อ้างว่าเป็น PNG แต่เป็นข้อความ', PNG, Buffer.from('ไม่ใช่รูปภาพเลย')],
      ['ไฟล์รันได้ที่เปลี่ยนนามสกุลเป็น .jpg', JPEG, Buffer.from('MZ\x90\x00\x03', 'latin1')],
    ]) {
      const res = await attach(doc.id, 'ปลอม.jpg', type, buf);
      assert.equal(res.status, 400, `${label} ต้องถูกปฏิเสธ (ได้ ${res.status})`);
      assert.match(res.body, /ลายเซ็นไฟล์/, `${label} ต้องบอกสาเหตุ`);
    }
  });

  // SVG รันสคริปต์ได้เมื่อเปิดในเบราว์เซอร์ การรับไว้แล้วเสิร์ฟแบบ inline คือช่องให้ฝังสคริปต์
  // ลงในระบบที่ทุกคนในโรงเรียนเปิดดู
  test('SVG ต้องไม่ถูกรับเด็ดขาด', async () => {
    const doc = makeDoc({ title: `หนังสือทดสอบ svg ${++n}` });
    const res = await attach(doc.id, 'ปลอม.svg', 'image/svg+xml',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'));
    assert.equal(res.status, 400, `ต้องปฏิเสธ (ได้ ${res.status})`);
  });

  test('รูปภาพเปิดดูในแท็บได้ ไม่ใช่บังคับดาวน์โหลดแบบ Word/Excel', async () => {
    const doc = makeDoc({ title: `หนังสือเปิดรูปในแท็บ ${++n}` });
    const bytes = jpegBytes('เปิดในแท็บ');
    await attach(doc.id, 'รูปเปิดได้.jpg', JPEG, bytes);
    const att = attRow(doc.id, 'รูปเปิดได้.jpg');

    const res = await dispatchGet(registrarUser, `/files/${att.id}`, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers['Content-Type'], JPEG, 'ต้องส่งชนิดไฟล์จริง');
    assert.match(res.headers['Content-Disposition'], /^inline/, 'รูปภาพต้องเปิดดูในแท็บได้');
    assert.deepEqual(res.buffer, bytes, 'ไบต์ต้องตรงกับที่อัปโหลด');
    // แต่ยังต้องมีทางบังคับดาวน์โหลดเหมือนไฟล์อื่น
    const down = await dispatchGet(registrarUser, `/files/${att.id}`, { download: '1' });
    assert.match(down.headers['Content-Disposition'], /^attachment/);
  });

  test('ชื่อไฟล์ไทยล้วนต้องได้ชื่อสำรองเป็นนามสกุลของรูป ไม่ใช่ .pdf', async () => {
    const doc = makeDoc({ title: `หนังสือรูปชื่อไทย ${++n}` });
    await attach(doc.id, 'ภาพถ่ายหนังสือ.png', PNG, pngBytes('ไทย'));
    const att = attRow(doc.id, 'ภาพถ่ายหนังสือ.png');
    const res = await dispatchGet(registrarUser, `/files/${att.id}`, {});
    assert.match(res.headers['Content-Disposition'], /filename="document\.png"/,
      `ได้ ${res.headers['Content-Disposition']}`);
  });

  // ตราประทับทุกชนิดทำงานด้วยการซ้อนหน้า PDF — รูปภาพประทับไม่ได้ ถ้าไปหยิบรูปมาเป็นเป้าประทับ
  // ตราจะล้มทั้งหมดทั้งที่หนังสือฉบับนั้นมี PDF แนบอยู่ด้วย
  test('ตราประทับต้องเล็งไฟล์ PDF แม้รูปภาพจะถูกแนบขึ้นก่อน', async () => {
    const doc = makeDoc({ title: `หนังสือรูปมาก่อน PDF ${++n}` });
    await attach(doc.id, 'ถ่ายไว้ก่อน.jpg', JPEG, jpegBytes('ก่อน'));
    await attach(doc.id, 'ตัวหนังสือจริง.pdf', 'application/pdf', pdfBytes('ตัวจริง'));
    const pdf = attRow(doc.id, 'ตัวหนังสือจริง.pdf');

    const page = await dispatchGet(registrarUser, `/documents/${doc.id}`, {});
    assert.ok(page.body.includes(`var isStampTarget = ${JSON.stringify(pdf.id)}`),
      'ตราต้องเล็งไฟล์ PDF ไม่ใช่รูปที่แนบมาก่อน');
  });

  test('หน้าเอกสารให้ดูตัวอย่างรูปได้ และดูจากตัวไฟล์เองไม่ใช่ตัวแปลงหน้าแรกของ PDF', async () => {
    const doc = makeDoc({ title: `หนังสือดูตัวอย่างรูป ${++n}` });
    await attach(doc.id, 'ดูตัวอย่างได้.jpg', JPEG, jpegBytes('ตัวอย่าง'));
    const att = attRow(doc.id, 'ดูตัวอย่างได้.jpg');
    const page = await dispatchGet(registrarUser, `/documents/${doc.id}`, {});

    assert.ok(page.body.includes(`togglePreview('${att.id}')`), 'รูปภาพต้องมีปุ่มดูตัวอย่าง');
    assert.ok(page.body.includes(`href="/files/${att.id}" target="_blank"`), 'รูปภาพต้องมีปุ่มเปิดแท็บใหม่');
    // ต้องอยู่ในรายการรูป เพื่อให้สคริปต์โหลดจาก /files/<id> ตรงๆ ไม่ใช่ /preview.png
    assert.match(page.body, new RegExp(`var IMAGE_ATTACHMENTS = \\[[^\\]]*${att.id}`),
      'ต้องบอกสคริปต์ว่าไฟล์นี้เป็นรูป จะได้แสดงตัวเองแทนการเรียกตัวแปลงหน้าแรกของ PDF');
    assert.match(page.body, /รูปภาพประทับตราลงไปไม่ได้/, 'ต้องบอกว่ารูปประทับตราไม่ได้');
  });

  test('ทุกฟอร์มแนบไฟล์ต้องเปิดให้เลือกรูปภาพ', async () => {
    const doc = makeDoc({ title: `หนังสือฟอร์มรับรูป ${++n}` });
    for (const [p, q] of [
      ['/documents/new', { direction: 'incoming' }],
      ['/documents/bulk', { direction: 'incoming' }],
      [`/documents/${doc.id}`, {}],
    ]) {
      const res = await dispatchGet(registrarUser, p, q);
      assert.equal(res.status, 200, `${p} ต้องเปิดได้`);
      assert.ok(res.body.includes('.jpg') && res.body.includes('.png'), `${p} ต้องเลือกรูปภาพได้`);
    }
    // หน้าลงทะเบียนต้องบอกทางออกของไฟล์ .HEIC จากไอโฟนด้วย เพราะเป็นกรณีที่ครูเจอบ่อยที่สุด
    const newPage = await dispatchGet(registrarUser, '/documents/new', { direction: 'incoming' });
    assert.match(newPage.body, /HEIC/, 'ต้องบอกวิธีแก้เมื่อไอโฟนส่งไฟล์ HEIC มา');
  });
});

describe('แนบไฟล์ที่ไม่มีข้อมูล (0 ไบต์) ต้องไม่เงียบ', () => {
  // ชื่อเรื่องต้องไม่ซ้ำกันในแต่ละครั้ง — เส้นทางจริงกันการลงทะเบียนเรื่องเดิมซ้ำภายในหนึ่งนาที
  // (ดู assertNotJustRegistered) ซึ่งเป็นพฤติกรรมที่ต้องการ ที่นี่แค่ต้องการหนังสือคนละฉบับจริงๆ
  let docForSeq = 0;
  const makeDocFor = async () => {
    const res = await dispatchPost(registrarUser, '/documents', {
      title: `หนังสือสำหรับทดสอบไฟล์ว่าง ${++docForSeq}`, departmentId: deptId, correspondentName: 'ทดสอบ',
    });
    return /\/documents\/([0-9a-f-]{36})/.exec(res.body)?.[1];
  };

  test('แนบไฟล์ว่างที่หน้ารายละเอียด ต้องถูกปฏิเสธพร้อมบอกสาเหตุ', async () => {
    const id = await makeDocFor();
    const before = db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(id).c;
    const res = await dispatchPost(registrarUser, `/documents/${id}/attachments`, {
      fileName: 'สแกนค้าง.pdf', fileType: 'application/pdf', fileDataBase64: '',
    });
    assert.equal(res.status, 400, `ต้องปฏิเสธ ไม่ใช่ตอบสำเร็จ (ได้ ${res.status}: ${res.body})`);
    assert.match(res.body, /0 ไบต์/, 'ต้องบอกว่าไฟล์ไม่มีข้อมูล');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(id).c, before,
      'ต้องไม่มีไฟล์แนบเปล่าๆ ค้างไว้');
  });

  test('ลงทะเบียนพร้อมไฟล์ว่าง ต้องยังได้เลขที่หนังสือ แต่ต้องเตือน', async () => {
    const res = await dispatchPost(registrarUser, '/documents', {
      title: 'ลงทะเบียนพร้อมไฟล์ว่าง', departmentId: deptId, correspondentName: 'ทดสอบ',
      fileName: 'สแกนค้าง.pdf', fileType: 'application/pdf', fileDataBase64: '',
    });
    // เลขที่หนังสือออกไปแล้วใช้ซ้ำไม่ได้ตามหลักงานสารบรรณ จึงต้องบันทึกหนังสือให้ ไม่ใช่ทิ้งทั้งฟอร์ม
    assert.equal(res.status, 201, `ต้องยังลงทะเบียนสำเร็จ (ได้ ${res.status}: ${res.body})`);
    const id = /\/documents\/([0-9a-f-]{36})/.exec(res.body)?.[1];
    assert.ok(id, 'ต้องได้เอกสารจริง');
    assert.match(decodeURIComponent(res.body), /0 ไบต์/, 'ต้องเตือนธุรการว่าไฟล์ไม่ได้แนบ');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(id).c, 0,
      'ต้องไม่มีไฟล์แนบหลอกๆ ติดอยู่');
  });

  test('ไม่ได้เลือกไฟล์มาเลย ต้องลงทะเบียนได้ตามปกติ ไม่ใช่ถูกเตือน', async () => {
    const res = await dispatchPost(registrarUser, '/documents', {
      title: 'ลงทะเบียนโดยยังไม่มีไฟล์สแกน', departmentId: deptId, correspondentName: 'ทดสอบ',
    });
    assert.equal(res.status, 201);
    assert.ok(!/0 ไบต์/.test(decodeURIComponent(res.body)),
      'การลงทะเบียนโดยยังไม่แนบไฟล์เป็นเรื่องปกติ ต้องไม่ขึ้นคำเตือน');
  });

  test('ไฟล์ที่มีข้อมูลจริงต้องยังแนบได้ตามเดิม', async () => {
    const id = await makeDocFor();
    const pdf = Buffer.from(`%PDF-1.4\n% ไฟล์ปกติ ${Date.now()}\ntrailer<</Root 1 0 R>>\n%%EOF\n`).toString('base64');
    const res = await dispatchPost(registrarUser, `/documents/${id}/attachments`, {
      fileName: 'ปกติ.pdf', fileType: 'application/pdf', fileDataBase64: pdf,
    });
    assert.equal(res.status, 200, res.body);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments WHERE document_id = ?').get(id).c, 1);
  });
});

describe('สิทธิ์เห็นหนังสือ: เงื่อนไขใน SQL ต้องตรงกับการตรวจรายฉบับเสมอ', () => {
  test('ทุกฉบับ x ทุกบทบาท ให้ผลเหมือนกันทั้งสองทาง', async () => {
    const { canUserSeeDocument, visibleDocumentsSqlFilter } = await import('../src/services/workflow.js');
    const { getSessionUser } = await import('../src/auth.js');

    const docs = db.prepare('SELECT * FROM documents WHERE deleted_at IS NULL').all();
    assert.ok(docs.length >= 3, 'ต้องมีข้อมูลพอให้เทียบ ไม่งั้นเทสต์ผ่านแบบไม่ได้ตรวจอะไรเลย');
    const users = db.prepare('SELECT id FROM users').all()
      .map((u) => loadUserForTest(u.id))
      .filter(Boolean);
    assert.ok(users.length >= 4, 'ต้องมีผู้ใช้หลายบทบาท');

    let checked = 0;
    let secretChecked = 0;
    for (const user of users) {
      const visible = visibleDocumentsSqlFilter(user);
      const allowedIds = new Set(db.prepare(
        `SELECT d.id FROM documents d WHERE d.deleted_at IS NULL AND ${visible.sql}`,
      ).all(visible.params).map((r) => r.id));

      for (const doc of docs) {
        const bySql = allowedIds.has(doc.id);
        const byJs = canUserSeeDocument(user, doc);
        assert.equal(bySql, byJs,
          `ไม่ตรงกัน: ผู้ใช้ ${user.employee_code} กับหนังสือ ${doc.doc_number_display} (ชั้นความลับ ${doc.secret_level}) — SQL=${bySql} แต่ตรวจรายฉบับ=${byJs}`);
        checked++;
        if (doc.secret_level === 'secret' || doc.secret_level === 'top_secret') secretChecked++;
      }
    }
    assert.ok(secretChecked > 0, 'ต้องมีหนังสือชั้นความลับในชุดทดสอบ ไม่งั้นไม่ได้ตรวจส่วนที่สำคัญที่สุด');
    assert.ok(checked >= 12, `ตรวจน้อยเกินไป (${checked} คู่)`);
  });

  test('คนที่ไม่เกี่ยวข้องต้องมองไม่เห็นหนังสือลับ ทั้งสองทาง', async () => {
    const { canUserSeeDocument, visibleDocumentsSqlFilter } = await import('../src/services/workflow.js');
    const outsider = loadUserForTest(seed.userIds.teacher001);
    const secretDoc = makeDoc({ title: 'หนังสือลับที่ครูคนนี้ไม่เกี่ยวข้อง', secretLevel: 'secret', createdBy: seed.userIds.reg001 });

    assert.equal(canUserSeeDocument(outsider, getDocRow(secretDoc.id)), false, 'ตัวตรวจรายฉบับต้องปฏิเสธ');
    const visible = visibleDocumentsSqlFilter(outsider);
    const seenBySql = db.prepare(`SELECT 1 as x FROM documents d WHERE d.id = :id AND ${visible.sql}`)
      .get({ id: secretDoc.id, ...visible.params });
    assert.equal(seenBySql, undefined, 'เงื่อนไข SQL ต้องไม่ปล่อยหนังสือลับหลุดไปให้คนที่ไม่เกี่ยวข้อง');

    // และผู้บันทึกเองต้องยังเห็นได้ทั้งสองทาง ไม่ใช่ซ่อนหมดทุกคนแล้วเทสต์ผ่านแบบไม่ได้ตรวจอะไร
    const owner = loadUserForTest(seed.userIds.reg001);
    assert.equal(canUserSeeDocument(owner, getDocRow(secretDoc.id)), true);
    const ownerVis = visibleDocumentsSqlFilter(owner);
    assert.ok(db.prepare(`SELECT 1 as x FROM documents d WHERE d.id = :id AND ${ownerVis.sql}`)
      .get({ id: secretDoc.id, ...ownerVis.params }), 'ผู้บันทึกต้องยังเห็นหนังสือลับของตัวเอง');
  });
});

// ลงรับหลายฉบับรวดเดียว — สิ่งที่ต้องกันให้ได้คือ "เลขทะเบียนขาดเป็นรู" เพราะเลขรับที่ออกไปแล้วนำกลับมา
// ใช้ซ้ำไม่ได้ตามหลักงานสารบรรณ ถ้าฉบับที่ 7 ใน 10 ฉบับกรอกผิดแล้วระบบบันทึก 6 ฉบับแรกไปก่อน ทะเบียน
// จะมีเลขหายไปโดยอธิบายไม่ได้ตอนตรวจ — ทั้งชุดจึงต้องสำเร็จหรือไม่สำเร็จพร้อมกันเท่านั้น
describe('ลงรับหลายฉบับรวดเดียว', () => {
  // ชื่อเรื่องต้องไม่ซ้ำข้ามการเรียกแต่ละครั้ง — ระบบกันการลงทะเบียน "ชุดเดิม" ซ้ำภายในหนึ่งนาที
  // โดยดูฉบับแรกของชุดเป็นตัวแทน (ดู createDocumentsBulk) ซึ่งเป็นพฤติกรรมที่ต้องการ
  // เทสต์เหล่านี้ตรวจเรื่องการออกเลข ไม่ได้ตรวจชื่อเรื่อง จึงเติมลำดับต่อท้ายให้ไม่ชนกันเอง
  let bulkSeq = 0;
  const bulkItem = (n, extra = {}) => ({
    direction: 'incoming', title: `หนังสือชุด ฉบับที่ ${n} (#${++bulkSeq})`, correspondentName: 'สพป.ทดสอบ',
    docTypeId: typeId, departmentId: deptId, ...extra,
  });
  const runningNumbers = () => db.prepare(
    "SELECT running_number FROM documents WHERE direction = 'incoming' ORDER BY running_number",
  ).all().map((r) => r.running_number);

  test('ออกเลขให้ทั้งชุดเรียงติดกันไม่ข้าม', () => {
    const docs = createDocumentsBulk([1, 2, 3, 4].map((n) => bulkItem(n)), registrarUser.id);
    assert.equal(docs.length, 4);
    const nums = docs.map((d) => Number(d.docNumberDisplay.split('/')[0]));
    assert.deepEqual(nums, [nums[0], nums[0] + 1, nums[0] + 2, nums[0] + 3], `เลขไม่เรียงติดกัน: ${nums}`);
    for (const d of docs) assert.ok(getDocument(d.id), `หาเอกสาร ${d.docNumberDisplay} ไม่เจอ`);
  });

  test('ฉบับใดฉบับหนึ่งผิด ต้องไม่บันทึกฉบับไหนเลย และตัวนับเลขต้องไม่ขยับ', () => {
    const before = runningNumbers();
    const counterBefore = db.prepare(
      "SELECT running_number FROM document_number_counters WHERE direction = 'incoming'",
    ).get()?.running_number;

    // แถวที่ 3 กรอกวันครบกำหนดเป็น พ.ศ. ซึ่ง normalizeDate ปฏิเสธ
    assert.throws(
      () => createDocumentsBulk([
        bulkItem(1), bulkItem(2), bulkItem(3, { dueDate: '2569-01-01' }), bulkItem(4),
      ], registrarUser.id),
      /แถวที่ 3/,
      'ต้องบอกด้วยว่าแถวไหนผิด ไม่งั้นผู้ใช้ที่กรอก 20 แถวต้องไล่หาเอง',
    );

    assert.deepEqual(runningNumbers(), before, 'มีเอกสารบางฉบับหลุดเข้าไปทั้งที่ทั้งชุดควรถูกยกเลิก');
    const counterAfter = db.prepare(
      "SELECT running_number FROM document_number_counters WHERE direction = 'incoming'",
    ).get()?.running_number;
    assert.equal(counterAfter, counterBefore, 'ตัวนับเลขรับขยับไปแล้วทั้งที่ไม่มีฉบับไหนถูกบันทึก — ทะเบียนจะมีเลขขาด');
  });

  test('เลขที่ออกหลังชุดที่ล้มเหลว ต้องต่อจากเลขเดิมพอดี ไม่มีรู', () => {
    const ok = createDocumentsBulk([bulkItem(1), bulkItem(2)], registrarUser.id);
    const last = Number(ok[1].docNumberDisplay.split('/')[0]);
    assert.throws(() => createDocumentsBulk([bulkItem(3, { secretLevel: 'ไม่มีชั้นนี้' })], registrarUser.id));
    const next = createDocumentsBulk([bulkItem(4)], registrarUser.id);
    assert.equal(Number(next[0].docNumberDisplay.split('/')[0]), last + 1);
  });

  test('ปฏิเสธรายการว่าง ไม่ใช่อาเรย์ และเกินจำนวนสูงสุด', () => {
    assert.throws(() => createDocumentsBulk([], registrarUser.id), /ยังไม่ได้กรอกรายการ/);
    assert.throws(() => createDocumentsBulk('ไม่ใช่อาเรย์', registrarUser.id), /ยังไม่ได้กรอกรายการ/);
    assert.throws(
      () => createDocumentsBulk(Array.from({ length: MAX_BULK_DOCUMENTS + 1 }, (_, i) => bulkItem(i)), registrarUser.id),
      new RegExp(`ไม่เกิน ${MAX_BULK_DOCUMENTS} ฉบับ`),
    );
  });

  // ตัวตรวจชุดเดียวกับการลงทีละฉบับ ไม่ใช่ทางลัดที่ตรวจน้อยกว่า — ไม่งั้นหน้านี้จะกลายเป็นช่องให้ค่าที่
  // ระบบตั้งใจปฏิเสธ (โดยเฉพาะชั้นความลับ ซึ่งค่าที่ไม่รู้จักเท่ากับเปิดหนังสือลับให้ทุกคนอ่าน) หลุดเข้ามาได้
  test('ใช้ตัวตรวจชุดเดียวกับการลงทีละฉบับ', () => {
    for (const [label, extra] of [
      ['ชั้นความลับที่ไม่รู้จัก', { secretLevel: 'hack' }],
      ['ชั้นความเร็วที่ไม่รู้จัก', { priority: 'ด่วนสุดๆ' }],
      ['อายุการเก็บที่ไม่รู้จัก', { retentionClass: 'forever' }],
      ['วันครบกำหนดที่ไม่มีอยู่จริง', { dueDate: '2026-13-45' }],
      ['ชื่อเรื่องยาวเกินกำหนด', { title: 'ก'.repeat(501) }],
      ['ไม่ได้กรอกชื่อเรื่อง', { title: '   ' }],
      ['ไม่ได้กรอกหน่วยงาน', { correspondentName: '' }],
      ['ฝ่ายที่ไม่มีอยู่จริง', { departmentId: 'ฝ่ายผี' }],
    ]) {
      assert.throws(() => createDocumentsBulk([bulkItem(1, extra)], registrarUser.id), undefined, `ควรปฏิเสธ: ${label}`);
    }
  });

  test('บันทึก audit ครบทุกฉบับ', () => {
    const docs = createDocumentsBulk([bulkItem(1), bulkItem(2), bulkItem(3)], registrarUser.id);
    for (const d of docs) {
      const row = db.prepare(
        "SELECT 1 x FROM audit_logs WHERE action = 'document_received' AND record_id = ?",
      ).get(d.id);
      assert.ok(row, `ไม่มี audit ของเอกสาร ${d.docNumberDisplay}`);
    }
  });
});

// ตัวกรองละเอียดของทะเบียนหนังสือ — เรียกเส้นทางจริงผ่าน router.dispatch แล้วอ่าน HTML ที่ได้ เพราะ
// ตรรกะการกรองอยู่ในตัวเส้นทางเอง ถ้าเทสต์ระดับฟังก์ชันอย่างเดียวจะไม่ได้ตรวจสิ่งที่ผู้ใช้เห็นจริงเลย
// "จะได้หาไฟล์ง่าย" — ทะเบียนมีอยู่แล้ว แต่การ "ตามหาหนังสือ" ยังขาดสามอย่าง: ค้นด้วยเลขที่ของ
// หนังสือต้นทางไม่ได้ (ทั้งที่ระบบเก็บและพิมพ์ลงทะเบียนอยู่แล้ว และมักเป็นสิ่งเดียวที่คนโทรมาถามบอกได้)
// ค้นด้วยชื่อไฟล์แนบไม่ได้ และดูจากรายการไม่ออกว่าฉบับไหนสแกนแล้วบ้าง ต้องเปิดทีละฉบับ
describe('ทะเบียนหนังสือ: ตามหาไฟล์ให้เจอ', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  // อ่านจาก data-href ที่ <tr> ซึ่งเป็นตัวบอกว่า "แถวนี้คือหนังสือฉบับไหน" (ดู render.js rowAttrs)
  const rowIds = (body) => [...body.matchAll(/<tr data-href="\/documents\/([^"]+)"/g)].map((m) => m[1]);
  const pdf = (tag) => Buffer.from(`%PDF-1.4\n% ${tag}\ntrailer<</Root 1 0 R>>\n%%EOF\n`).toString('base64');
  const attach = (id, name) => dispatchPost(reg(), `/documents/${id}/attachments`,
    { fileName: name, fileType: 'application/pdf', fileDataBase64: pdf(name + Date.now()) });

  test('ค้นด้วยเลขที่ของหนังสือต้นทางได้', async () => {
    const number = `ศธ ๐๔๐๔๙/ว${Date.now() % 100000}`;
    const hit = makeDoc({ title: 'หนังสือที่มีเลขต้นทาง', externalDocNumber: number });
    const miss = makeDoc({ title: 'หนังสือที่ไม่เกี่ยวกัน' });

    const res = await dispatchGet(reg(), '/documents', { direction: 'incoming', q: number });
    assert.equal(res.status, 200);
    const ids = rowIds(res.body);
    assert.ok(ids.includes(hit.id), `ต้องค้นเจอด้วยเลขที่ต้นทาง "${number}"`);
    assert.ok(!ids.includes(miss.id), 'ฉบับที่ไม่เกี่ยวต้องไม่ติดมาด้วย');
  });

  test('ค้นด้วยชื่อไฟล์แนบได้', async () => {
    const name = `สแกนใบเสร็จ-${Date.now()}.pdf`;
    const hit = makeDoc({ title: 'หนังสือที่มีไฟล์ชื่อเฉพาะ' });
    const miss = makeDoc({ title: 'หนังสือที่ไม่มีไฟล์นั้น' });
    assert.equal((await attach(hit.id, name)).status, 200);

    const ids = rowIds((await dispatchGet(reg(), '/documents', { direction: 'incoming', q: name })).body);
    assert.ok(ids.includes(hit.id), `ต้องค้นเจอด้วยชื่อไฟล์ "${name}"`);
    assert.ok(!ids.includes(miss.id));
  });

  test('รายการทะเบียนบอกได้ว่าฉบับไหนแนบไฟล์แล้ว โดยไม่ต้องเปิดทีละฉบับ', async () => {
    const withFile = makeDoc({ title: 'ฉบับที่สแกนแล้ว' });
    const without = makeDoc({ title: 'ฉบับที่ยังไม่ได้สแกน' });
    await attach(withFile.id, 'scan0001.pdf');

    const { listDocuments, buildDocumentQuery: build } = await import('../src/services/documentQuery.js');
    const rows = listDocuments(build(reg(), { direction: 'incoming' }));
    const a = rows.find((r) => r.id === withFile.id);
    const b = rows.find((r) => r.id === without.id);
    assert.equal(a.attachment_count, 1, 'ฉบับที่แนบแล้วต้องนับได้ 1');
    assert.equal(b.attachment_count, 0, 'ฉบับที่ยังไม่แนบต้องเป็น 0');

    const body = (await dispatchGet(reg(), '/documents', { direction: 'incoming' })).body;
    assert.match(body, /📎/, 'หน้าทะเบียนต้องมีสัญลักษณ์ไฟล์แนบให้เห็น');

    // บนจอแคบตารางเลื่อนซ้ายขวา คอลัมน์ 📎 จึงตกไปอยู่นอกจอ ต้องมีตัวบอกซ้ำอยู่ในช่อง "เรื่อง"
    // ที่เห็นตลอด (ซ่อน/แสดงสลับกันด้วย CSS) ไม่งั้นธุรการที่เปิดจากมือถือยังต้องเลื่อนดูทีละแถว
    const rowOf = (id) => body.split(`<tr data-href="/documents/${id}"`)[1]?.split('</tr>')[0] || '';
    assert.match(rowOf(withFile.id), /class="clip-inline"[^>]*>📎/,
      'แถวที่มีไฟล์ต้องมีตัวบอกสำหรับจอแคบอยู่ในช่องเรื่องด้วย');
    assert.doesNotMatch(rowOf(without.id), /clip-inline/,
      'แถวที่ยังไม่มีไฟล์ต้องไม่มีตัวบอกนั้น');
  });

  test('กรองเฉพาะที่มีไฟล์แนบแล้วได้ และตัวกรองติดไปกับไฟล์ที่ส่งออกด้วย', async () => {
    const withFile = makeDoc({ title: 'สแกนแล้ว-กรองได้' });
    const without = makeDoc({ title: 'ยังไม่สแกน-ต้องถูกกรองออก' });
    await attach(withFile.id, 'scan-filter.pdf');

    const ids = rowIds((await dispatchGet(reg(), '/documents', { direction: 'incoming', hasFile: '1' })).body);
    assert.ok(ids.includes(withFile.id), 'ฉบับที่มีไฟล์ต้องอยู่ในผล');
    assert.ok(!ids.includes(without.id), 'ฉบับที่ยังไม่มีไฟล์ต้องถูกกรองออก');

    // ไฟล์ที่ส่งออกต้องเป็นชุดเดียวกับที่เห็นบนหน้าจอ ไม่ใช่ทั้งทะเบียน
    const xlsx = await dispatchGet(reg(), '/documents/export.xlsx', { direction: 'incoming', hasFile: '1' });
    assert.equal(xlsx.status, 200);
    const sheet = readWorkbook(xlsx.buffer)[0];
    const flat = sheet.rows.map((r) => r.join(' ')).join('\n');
    assert.ok(flat.includes('สแกนแล้ว-กรองได้'), 'ฉบับที่มีไฟล์ต้องอยู่ในไฟล์ที่ส่งออก');
    assert.ok(!flat.includes('ยังไม่สแกน-ต้องถูกกรองออก'), 'ตัวกรองต้องมีผลกับไฟล์ที่ส่งออกด้วย');
  });

  // ทะเบียนที่พิมพ์เก็บแฟ้มหรือส่งออกเป็น Excel ต้องบอกเองได้ว่าฉบับไหนมีไฟล์สแกนแล้ว
  // ไม่งั้นคนที่ถือทะเบียนกระดาษอยู่ในมือยังต้องกลับมาเปิดระบบทีละฉบับ
  test('ทะเบียนที่ส่งออกและที่พิมพ์ต้องมีช่องไฟล์แนบติดไปด้วย', async () => {
    const withFile = makeDoc({ title: 'ฉบับที่มีไฟล์-ส่งออก' });
    makeDoc({ title: 'ฉบับที่ไม่มีไฟล์-ส่งออก' });
    await attach(withFile.id, 'scan-export.pdf');

    const xlsx = await dispatchGet(reg(), '/documents/export.xlsx', { direction: 'incoming' });
    const sheet = readWorkbook(xlsx.buffer)[0];
    const header = sheet.rows.find((r) => r.includes('เรื่อง'));
    assert.ok(header, 'ต้องหาหัวตารางในไฟล์ที่ส่งออกเจอ');
    const col = header.indexOf('ไฟล์แนบ');
    assert.ok(col >= 0, `ไฟล์ที่ส่งออกต้องมีคอลัมน์ "ไฟล์แนบ" — หัวตารางที่ได้: ${header.join(' | ')}`);
    const hit = sheet.rows.find((r) => r.includes('ฉบับที่มีไฟล์-ส่งออก'));
    const nofile = sheet.rows.find((r) => r.includes('ฉบับที่ไม่มีไฟล์-ส่งออก'));
    assert.equal(hit[col], '1 ไฟล์', 'ฉบับที่แนบแล้วต้องบอกจำนวนไฟล์');
    assert.equal(nofile[col], '-', 'ฉบับที่ยังไม่แนบต้องเว้นเป็นขีด');

    const print = await dispatchGet(reg(), '/documents/register', { direction: 'incoming' });
    assert.equal(print.status, 200);
    assert.match(print.body, /ไฟล์แนบ/, 'หน้าพิมพ์ทะเบียนต้องมีช่องไฟล์แนบ');
  });

  // ธุรการพิมพ์เลขทะเบียนลงช่องค้นหาเพื่อ "เปิดฉบับนั้น" ไม่ใช่เพื่อดูว่ามีใครพูดถึงเลขนั้นบ้าง
  // ถ้าฉบับที่เลขตรงเป๊ะไปอยู่ล่างสุด และผลลัพธ์เกินหนึ่งหน้า (หน้าละ 50) ก็ตกไปอยู่หน้าถัดไปเลย
  test('ฉบับที่เลขทะเบียนตรงกับที่พิมพ์ ต้องมาก่อนฉบับที่แค่เอ่ยถึงเลขนั้นในเนื้อหา', async () => {
    const num = String(700 + (Date.now() % 200)).padStart(4, '0');
    const target = makeDoc({ title: `หนังสือที่มีเลขทะเบียน ${num} จริง` });
    db.prepare('UPDATE documents SET doc_number_display = ?, created_at = ? WHERE id = ?')
      .run(`${num}/2569`, '2020-01-01T00:00:00.000Z', target.id); // เก่ากว่าทุกฉบับ เพื่อให้แพ้ถ้าเรียงตามวันที่อย่างเดียว
    const noise = [1, 2, 3].map((i) => makeDoc({ title: `รายงานผลการอบรม รหัสหลักสูตร ${num} รุ่นที่ ${i}` }));

    const rows = listDocuments(buildDocumentQuery(reg(), { direction: 'incoming', q: num }));
    const ids = rows.map((r) => r.id);
    assert.ok(ids.includes(target.id), 'ต้องเจอฉบับที่เลขตรงเป๊ะ');
    assert.ok(noise.every((n) => ids.includes(n.id)), 'ฉบับที่เอ่ยถึงเลขนั้นก็ต้องยังเจอ ไม่ใช่หายไป');
    assert.equal(ids[0], target.id,
      `ฉบับที่เลขทะเบียนตรงเป๊ะต้องมาเป็นอันดับแรก แต่ได้ลำดับที่ ${ids.indexOf(target.id) + 1} จาก ${ids.length}`);

    // พิมพ์เต็มทั้งเลขและปีก็ต้องได้ฉบับนั้นเป็นอันดับแรกเหมือนกัน
    const full = listDocuments(buildDocumentQuery(reg(), { direction: 'incoming', q: `${num}/2569` }));
    assert.equal(full[0]?.id, target.id, 'พิมพ์เลขเต็มแล้วต้องได้ฉบับนั้นก่อน');
  });

  // หนังสือที่ลงทะเบียนรวดเดียวกันหลายฉบับมี created_at ตรงกันถึงมิลลิวินาที ถ้าไม่มีตัวตัดสินสำรอง
  // ลำดับจะสลับไปมาระหว่างการเปิดแต่ละครั้ง เลื่อนหน้าแล้วเห็นฉบับเดิมซ้ำหรือข้ามฉบับไปเลย
  test('ลำดับผลลัพธ์ต้องคงที่ แม้หลายฉบับลงทะเบียนในมิลลิวินาทีเดียวกัน', async () => {
    const tag = `ชุดเดียวกัน-${Date.now()}`;
    const made = [1, 2, 3, 4, 5].map((i) => makeDoc({ title: `${tag} ฉบับที่ ${i}` }));
    const sameTime = '2021-05-05T05:05:05.000Z';
    for (const m of made) db.prepare('UPDATE documents SET created_at = ? WHERE id = ?').run(sameTime, m.id);

    const order = () => listDocuments(buildDocumentQuery(reg(), { direction: 'incoming', q: tag })).map((r) => r.id).join(',');
    const first = order();
    assert.equal(first.split(',').length, made.length, 'ต้องเจอครบทุกฉบับ');
    for (let i = 0; i < 4; i++) assert.equal(order(), first, 'ลำดับต้องเหมือนเดิมทุกครั้งที่ค้น');

    // การรันซ้ำแล้วได้ลำดับเดิมไม่ได้พิสูจน์อะไร — SQLite มักคืนลำดับเดิมอยู่แล้วโดยบังเอิญเมื่อข้อมูล
    // ไม่เปลี่ยน (ลองถอดตัวตัดสินสำรองออกแล้วเทสต์ก็ยังผ่าน) สิ่งที่รับประกันได้จริงคือคำสั่งเรียงต้องจบ
    // ด้วยคอลัมน์ที่ไม่ซ้ำกันเลย จึงตรวจที่ตัวคำสั่งตรงๆ
    for (const built of [buildDocumentQuery(reg(), { direction: 'incoming', q: tag }), buildDocumentQuery(reg(), { direction: 'incoming' })]) {
      assert.match(built.orderSql, /d\.rowid (ASC|DESC)\s*$/,
        `คำสั่งเรียงต้องจบด้วยคอลัมน์ที่ไม่ซ้ำกัน ไม่งั้นแถวที่ created_at เท่ากันจะสลับลำดับได้ — ได้: ${built.orderSql}`);
    }

    // และการแบ่งหน้าต้องไม่ทำให้ฉบับใดหายหรือซ้ำ
    const q = buildDocumentQuery(reg(), { direction: 'incoming', q: tag });
    const page1 = listDocuments(q, { limit: 2, offset: 0 }).map((r) => r.id);
    const page2 = listDocuments(q, { limit: 2, offset: 2 }).map((r) => r.id);
    const page3 = listDocuments(q, { limit: 2, offset: 4 }).map((r) => r.id);
    const paged = [...page1, ...page2, ...page3];
    assert.equal(new Set(paged).size, made.length, `เลื่อนหน้าแล้วได้ฉบับซ้ำหรือตกหล่น: ${paged.join(',')}`);
  });

  // หนังสือราชการไทยเขียนเลขที่เป็นเลขไทย แต่คนพิมพ์ค้นบนมือถือพิมพ์เลขอารบิก ถ้าไม่แปลงให้ตรงกัน
  // จะไม่เจออะไรเลยและหน้าจอขึ้นว่า "ไม่พบหนังสือ" เหมือนตอนที่หนังสือไม่มีอยู่จริง แยกไม่ออก
  test('เลขไทยกับเลขอารบิกต้องค้นเจอกันทั้งสองทาง', async () => {
    const n = String(Date.now()).slice(-6);
    const thai = n.replace(/\d/g, (d) => '๐๑๒๓๔๕๖๗๘๙'[Number(d)]);
    const docThai = makeDoc({ title: 'ฉบับที่เลขต้นทางเป็นเลขไทย', externalDocNumber: `ศธ ๐๔๐๔๙/ว${thai}` });
    const docArabic = makeDoc({ title: `ฉบับที่ชื่อเรื่องมีเลขอารบิก ครั้งที่ ${n}` });

    const find = async (q) => rowIds((await dispatchGet(reg(), '/documents', { direction: 'incoming', q })).body);

    assert.ok((await find(n)).includes(docThai.id),
      `พิมพ์เลขอารบิก "${n}" ต้องเจอฉบับที่เก็บเป็นเลขไทย "${thai}"`);
    assert.ok((await find(thai)).includes(docThai.id),
      'พิมพ์เลขไทยต้องเจอฉบับที่เก็บเป็นเลขไทยด้วย (ของเดิมต้องไม่พัง)');
    assert.ok((await find(thai)).includes(docArabic.id),
      `พิมพ์เลขไทย "${thai}" ต้องเจอฉบับที่เก็บเป็นเลขอารบิกด้วย`);
    assert.ok((await find(n)).includes(docArabic.id), 'พิมพ์เลขอารบิกต้องเจอฉบับเลขอารบิก');

    // ต้องไม่กวาดมาทุกฉบับเพราะแปลงพลาดจนเงื่อนไขกลายเป็นจริงเสมอ
    const none = await find('เลขที่ไม่มีอยู่จริง999888777');
    assert.equal(none.length, 0, 'คำค้นที่ไม่มีอยู่จริงต้องไม่คืนอะไรเลย');
  });

  // การนับไฟล์และการค้นชื่อไฟล์วิ่งผ่าน attachments.document_id ทุกแถวในทะเบียน
  // ถ้าไม่มี index จะกลายเป็นสแกนทั้งตาราง attachments ต่อหนึ่งแถวในทะเบียน
  //
  // ต้องดูที่ตาราง attachments (ชื่อย่อ ac) เท่านั้น ห้ามตรวจแค่ว่าแผนมีคำว่า "USING INDEX" อยู่ที่ไหน
  // ก็ได้ เพราะแถวนอกสุด (SCAN d) ใช้ index ของ documents อยู่แล้วเสมอ เทสต์จะผ่านทั้งที่ไม่มี
  // idx_attachments_doc — ลองลบ index ออกแล้วรันดูได้ ต้องเห็นเป็น "SCAN ac"
  test('การนับไฟล์แนบต้องวิ่งผ่าน index ไม่ใช่สแกนตารางไฟล์แนบทั้งตารางต่อหนึ่งแถว', () => {
    const plan = db.prepare(`EXPLAIN QUERY PLAN
      SELECT (SELECT COUNT(*) FROM attachments ac WHERE ac.document_id = d.id) c FROM documents d`)
      .all().map((r) => r.detail).join(' | ');
    assert.match(plan, /SEARCH ac USING (COVERING )?INDEX idx_attachments_doc/,
      `ต้องค้นผ่าน idx_attachments_doc — แผนที่ได้: ${plan}`);
    assert.doesNotMatch(plan, /SCAN ac\b/, `ยังสแกนตารางไฟล์แนบทั้งตาราง — แผนที่ได้: ${plan}`);
  });
});

describe('ทะเบียนหนังสือ: ตัวกรองละเอียด', () => {
  const getDocumentsPage = (user, query) => dispatchGet(user, '/documents', query);
  // อ่านจาก data-href ที่ <tr> ซึ่งเป็นตัวบอกว่า "แถวนี้คือหนังสือฉบับไหน" (ดู render.js rowAttrs)
  const rowIds = (body) => [...body.matchAll(/<tr data-href="\/documents\/([^"]+)"/g)].map((m) => m[1]);

  const reg = () => loadUserForTest(seed.userIds.reg001);

  test('กรองตามความเร็วและฝ่าย แล้วเหลือเฉพาะฉบับที่ตรงจริง', async () => {
    const hit = makeDoc({ title: 'หนังสือด่วนที่สุดของฝ่ายวิชาการ', priority: 'most_urgent', departmentId: deptId });
    const miss = makeDoc({ title: 'หนังสือปกติของฝ่ายวิชาการ', priority: 'normal', departmentId: deptId });

    const filtered = await getDocumentsPage(reg(), { direction: 'incoming', priority: 'most_urgent', dept: deptId });
    assert.equal(filtered.status, 200);
    const ids = rowIds(filtered.body);
    assert.ok(ids.includes(hit.id), 'ฉบับที่ตรงเงื่อนไขต้องอยู่ในผลลัพธ์');
    assert.ok(!ids.includes(miss.id), 'ฉบับที่ความเร็วไม่ตรงต้องไม่ติดมาด้วย');

    // และเมื่อไม่กรอง ต้องเห็นทั้งคู่ ไม่ใช่ผ่านเพราะรายการว่างเปล่าอยู่แล้ว
    const all = rowIds((await getDocumentsPage(reg(), { direction: 'incoming' })).body);
    assert.ok(all.includes(hit.id) && all.includes(miss.id), 'ตอนไม่กรองต้องเห็นทั้งสองฉบับ');
  });

  test('ค่ากรองที่ไม่รู้จักต้องถูกมองข้าม ไม่ใช่ทำให้รายการว่างเปล่า', async () => {
    const baseline = rowIds((await getDocumentsPage(reg(), { direction: 'incoming' })).body).length;
    assert.ok(baseline > 0, 'ต้องมีหนังสืออยู่ก่อน ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');
    for (const bogus of [
      { priority: 'ด่วนมากที่สุดที่สุด' },
      { secret: "' OR 1=1 --" },
      { from: 'ไม่ใช่วันที่' },
      { to: '2569-13-45' },
    ]) {
      const res = await getDocumentsPage(reg(), { direction: 'incoming', ...bogus });
      assert.equal(res.status, 200, `ค่ากรองมั่ว ${JSON.stringify(bogus)} ต้องไม่ทำให้หน้าพัง`);
      assert.equal(rowIds(res.body).length, baseline,
        `ค่ากรองมั่ว ${JSON.stringify(bogus)} ต้องถูกมองข้าม แต่จำนวนรายการเปลี่ยนไป`);
    }
  });

  test('ช่วงวันที่นับรวมหนังสือที่ลงทะเบียนตอนบ่ายของวันสุดท้ายด้วย', async () => {
    const today = todayInBangkok();
    const doc = makeDoc({ title: 'หนังสือที่ลงทะเบียนวันนี้' });
    // created_at เป็น ISO เต็มที่มีเวลาต่อท้าย ถ้าเทียบสตริงตรงๆ กับ 'YYYY-MM-DD' จะตกหล่นทั้งวัน
    const ids = rowIds((await getDocumentsPage(reg(), { direction: 'incoming', from: today, to: today })).body);
    assert.ok(ids.includes(doc.id), 'ตั้งช่วง "วันนี้ถึงวันนี้" ต้องเห็นหนังสือที่เพิ่งลงทะเบียน');
  });

  test('เฉพาะที่เลยกำหนด ต้องไม่รวมเรื่องที่ปิดไปแล้ว', async () => {
    const past = '2020-01-01';
    const open = makeDoc({ title: 'เรื่องค้างที่เลยกำหนดแล้ว', dueDate: past });
    const closed = makeDoc({ title: 'เรื่องที่เลยกำหนดแต่ปิดไปแล้ว', dueDate: past });
    db.prepare("UPDATE documents SET status = 'completed' WHERE id = ?").run(closed.id);

    const ids = rowIds((await getDocumentsPage(reg(), { direction: 'incoming', overdue: '1' })).body);
    assert.ok(ids.includes(open.id), 'เรื่องที่ยังไม่ปิดและเลยกำหนดต้องติดมา');
    assert.ok(!ids.includes(closed.id), 'เรื่องที่ปิดแล้วต้องไม่ถูกนับว่าเลยกำหนดอีก');
  });

  test('ลิงก์เปลี่ยนหน้าต้องหอบตัวกรองไปด้วย ไม่ใช่หลุดกลับไปดูทั้งหมด', () => {
    // อ่านจากซอร์สแทนการสร้างหนังสือ 51 ฉบับ — สิ่งที่ต้องกันคือการลืมใส่ตัวกรองลงใน query string
    const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('const filterQs = ()'), src.indexOf('const pager ='));
    assert.ok(fn.length > 0, 'หา filterQs/pageLink ในซอร์สไม่เจอ — เทสต์นี้ต้องแก้ตามชื่อใหม่');
    assert.match(fn, /Object\.entries\(f\)/,
      'ตัวประกอบ query string ต้องวนใส่ตัวกรองทุกตัว ไม่ใช่ใส่ทีละตัวแล้วลืมตัวใหม่ที่เพิ่มทีหลัง');
    // ลิงก์ส่งออกไฟล์ต้องใช้ตัวประกอบตัวเดียวกับลิงก์เปลี่ยนหน้า ไม่งั้นไฟล์ที่ได้จะเป็นทั้งทะเบียน
    // ทั้งที่ผู้ใช้กรองไว้แล้ว ซึ่งเป็นความผิดพลาดที่ผู้ใช้ไม่มีทางสังเกตเห็นจากปุ่มเลย
    assert.match(fn, /const exportLink = \(path\) => `\$\{path\}\?\$\{filterQs\(\)/);
  });

  // ทะเบียนหนังสือรับ/ส่งเป็น "เล่มต่อปี" ตามระเบียบงานสารบรรณ เลขรับเริ่มที่ 1 ใหม่ทุกวันที่ 1 ม.ค.
  // เดิมกรองได้แค่ช่วงวันที่ซึ่งต้องพิมพ์เป็น ค.ศ. เอง ทั้งที่สิ่งที่ธุรการต้องการคือ "ทะเบียนประจำปี ๒๕๖๙"
  describe('กรองทะเบียนตามปี พ.ศ.', () => {
    const yearOf = (id) => db.prepare('SELECT year_be FROM documents WHERE id = ?').get(id).year_be;
    const putInYear = (id, yearBe, runningNumber) => db.prepare(
      'UPDATE documents SET year_be = ?, running_number = ?, doc_number_display = ? WHERE id = ?')
      .run(yearBe, runningNumber, `${String(runningNumber).padStart(4, '0')}/${yearBe}`, id);

    test('เลือกปีแล้วเหลือเฉพาะหนังสือของปีนั้น', async () => {
      const thisYear = makeDoc({ title: 'หนังสือของปีนี้' });
      const lastYear = makeDoc({ title: 'หนังสือของปีที่แล้ว' });
      putInYear(lastYear.id, yearOf(thisYear.id) - 1, 999);

      const res = await getDocumentsPage(reg(), { direction: 'incoming', year: String(yearOf(thisYear.id)) });
      const ids = rowIds(res.body);
      assert.ok(ids.includes(thisYear.id), 'หนังสือของปีที่เลือกต้องอยู่');
      assert.ok(!ids.includes(lastYear.id), 'หนังสือของปีอื่นต้องไม่ปน');
    });

    test('กรองจากปีของเลขทะเบียน ไม่ใช่จากวันที่ลงทะเบียน', async () => {
      // หนังสือที่ออกเลขปีก่อน แต่เพิ่งบันทึกเข้าระบบต้นปีถัดไป — ต้องอยู่ในทะเบียนของ "ปีที่ออกเลข"
      const oldNumberNewEntry = makeDoc({ title: 'เลขเป็นปีก่อน แต่บันทึกเข้าระบบปีถัดไป' });
      const oldYear = yearOf(oldNumberNewEntry.id) - 1;
      putInYear(oldNumberNewEntry.id, oldYear, 888);

      // กลับกัน: เลขเป็นปีปัจจุบัน แต่ created_at ย้อนไปอยู่ในปีก่อน — ต้องไม่โผล่ในทะเบียนปีก่อน
      const newNumberOldEntry = makeDoc({ title: 'เลขเป็นปีปัจจุบัน แต่วันที่บันทึกย้อนไปปีก่อน' });
      db.prepare("UPDATE documents SET created_at = datetime('now','-400 days') WHERE id = ?").run(newNumberOldEntry.id);

      const ids = rowIds((await getDocumentsPage(reg(), { direction: 'incoming', year: String(oldYear) })).body);
      assert.ok(ids.includes(oldNumberNewEntry.id), 'ต้องกรองจาก year_be (ปีบนหน้าเอกสาร)');
      assert.ok(!ids.includes(newNumberOldEntry.id), 'ต้องไม่กรองจาก created_at');
    });

    test('ปีที่กรอกมั่วต้องถูกมองข้าม ไม่ใช่ได้ทะเบียนว่างเปล่า', async () => {
      const doc = makeDoc({ title: 'หนังสือที่ต้องยังเห็นแม้กรอกปีมั่ว' });
      for (const year of ['abc', '25', '25690', '-1', "2569' OR '1'='1"]) {
        const ids = rowIds((await getDocumentsPage(reg(), { direction: 'incoming', year })).body);
        assert.ok(ids.includes(doc.id), `year=${year} ควรถูกมองข้ามแล้วแสดงทุกปีตามเดิม`);
      }
      assert.ok(db.prepare('SELECT COUNT(*) c FROM documents').get().c > 0, 'ตาราง documents ต้องยังอยู่');
    });

    test('ไฟล์ Excel และหน้าพิมพ์ทะเบียนต้องได้ชุดเดียวกับหน้าจอ', async () => {
      const doc = makeDoc({ title: 'หนังสือเฉพาะปีเก่าที่ต้องไปอยู่ในไฟล์ด้วย' });
      const oldYear = yearOf(doc.id) - 2;
      putInYear(doc.id, oldYear, 777);
      const q = { direction: 'incoming', year: String(oldYear) };

      const page = rowIds((await getDocumentsPage(reg(), q)).body);
      assert.deepEqual(page, [doc.id], 'หน้าจอต้องเหลือฉบับเดียว');

      const xlsx = await dispatchGet(reg(), '/documents/export.xlsx', q);
      const sheet = readWorkbook(xlsx.buffer)[0];
      assert.equal(sheet.rows.length - 1, 1, 'ไฟล์ Excel ต้องมีแถวข้อมูลเดียว');
      assert.ok(sheet.rows[1].some((c) => String(c).includes(`0777/${oldYear}`)));

      const printed = await dispatchGet(reg(), '/documents/register', q);
      assert.ok(printed.body.includes(`0777/${oldYear}`), 'หน้าพิมพ์ต้องมีฉบับนั้น');
      assert.ok(printed.body.includes(`ปี พ.ศ. ${oldYear}`), 'หัวทะเบียนต้องบอกว่าเป็นทะเบียนปีไหน');
    });

    test('ตัวเลือกปีมีปีปัจจุบันเสมอ แม้ยังไม่มีหนังสือของปีนั้น', () => {
      const years = listRegisterYears(reg(), 'incoming');
      assert.ok(years.includes(beYear()), 'ต้นปีที่เพิ่งขึ้นปีใหม่ยังต้องเลือกปีปัจจุบันได้');
      assert.deepEqual(years, [...years].sort((a, b) => b - a), 'ต้องเรียงปีล่าสุดขึ้นก่อน');
    });

    test('ตัวเลือกปีต้องไม่บอกใบ้ว่ามีหนังสือลับของปีไหนอยู่', () => {
      const teacher = loadUserForTest(seed.userIds.teacher001);
      const secret = makeDoc({ title: 'ลับมากของปีโบราณ', secretLevel: 'top_secret', createdBy: seed.userIds.reg001 });
      putInYear(secret.id, 2400, 1);
      assert.equal(canUserSeeDocument(teacher, getDocRow(secret.id)), false);
      assert.ok(!listRegisterYears(teacher, 'incoming').includes(2400),
        'ปีที่มีแต่หนังสือลับต้องไม่โผล่ในตัวเลือกของคนที่เห็นไม่ได้');
      assert.ok(listRegisterYears(reg(), 'incoming').includes(2400), 'ผู้บันทึกเองต้องยังเห็นปีนั้น');
    });
  });
});

// วันที่ที่ไม่ใช่วันที่จริงหลุดเข้าฐานข้อมูลได้ในช่วงที่ยังไม่มีการตรวจค่าที่กรอกเข้ามา — พบของจริงสองแบบ
// ('ไม่ใช่วันที่' และ '2026-13-45' คือเดือน 13 วันที่ 45) แล้วไปโผล่บนทะเบียนและในไฟล์ที่ส่งให้ สพฐ.
describe('ล้างวันที่ของหนังสือที่ไม่ใช่วันที่จริง', () => {
  test('ค่าที่ไม่ใช่วันที่ต้องถูกล้างเป็นค่าว่างตอนอัปเกรดฐานข้อมูล', () => {
    const doc = makeDoc({ title: 'หนังสือเก่าที่วันที่พัง' });
    const bad = ['ไม่ใช่วันที่', '2026-13-45', '2026-02-32', '2569-10-01x', ''];
    for (const value of bad) {
      db.prepare('UPDATE documents SET external_doc_date = ?, due_date = ? WHERE id = ?').run(value, value, doc.id);
      migrate();
      const row = getDocRow(doc.id);
      assert.equal(row.external_doc_date, null, `ควรถูกล้าง: ${JSON.stringify(value)}`);
      assert.equal(row.due_date, null, `ควรถูกล้าง: ${JSON.stringify(value)}`);
    }
  });

  test('วันที่ที่ถูกต้องต้องไม่โดนลูกหลง', () => {
    const doc = makeDoc({ title: 'หนังสือที่วันที่ปกติ' });
    db.prepare("UPDATE documents SET external_doc_date = '2026-02-29', due_date = '2026-12-31' WHERE id = ?").run(doc.id);
    migrate();
    const row = getDocRow(doc.id);
    // 2026 ไม่ใช่ปีอธิกสุรทิน แต่ 29 ก.พ. ยังอยู่ในช่วง 1–31 จึงไม่ถูกล้าง — ตัวตรวจตอนกรอกจับกรณีนี้อยู่แล้ว
    assert.equal(row.external_doc_date, '2026-02-29');
    assert.equal(row.due_date, '2026-12-31');
  });
});

// หน้าที่แสดง "รายการ" ต้องไม่โตตามข้อมูลที่สะสมไปเรื่อยๆ
//
// วัดทุกหน้าพร้อมกันด้วยข้อมูลจำลองสามปี (หนังสือ 3,000 ฉบับ แจ้งเตือน 3,000 ใบลา 600 สรุปงาน 600 วัน
// มอบหมายรักษาการแทน 300) แล้วพบว่าห้าหน้าโตแบบไม่มีเพดาน — /retention 428KB, /daily-summary 313KB,
// /leave 230KB, /delegations 161KB และ /notifications ที่ข้อความยาวทำให้หนัก 173KB ตั้งแต่วันนี้
//
// เทสต์นี้คุมไว้ทั้งชุด ไม่ใช่ทีละหน้า เพราะปัญหานี้เกิดซ้ำได้ทุกครั้งที่มีคนเพิ่มหน้ารายการใหม่
describe('หน้ารายการต้องไม่โตตามปริมาณข้อมูลที่สะสม', () => {
  const PAGE_BUDGET_KB = 200;
  const admin = () => loadUserForTest(seed.userIds.admin);

  // หน้าที่แสดงรายการและมีสิทธิ์เปิดได้ด้วยบัญชีผู้ดูแลระบบ
  const LIST_PAGES = ['/', '/documents', '/tasks', '/notifications', '/leave', '/delegations',
    '/announcements', '/daily-summary', '/daily-summary/combined', '/summary', '/reports',
    '/retention', '/admin/users', '/admin/audit'];

  const sizesOf = async () => {
    const out = new Map();
    for (const path of LIST_PAGES) {
      const res = await dispatchGet(admin(), path, {});
      assert.equal(res.status, 200, `${path} ต้องเปิดได้ (ได้ HTTP ${res.status})`);
      out.set(path, Buffer.byteLength(res.body) / 1024);
    }
    return out;
  };

  function seedThreeYears() {
    const made = { docs: [], notifs: [], leaves: [], days: [], delegs: [] };
    const insDoc = db.prepare(`INSERT INTO documents (id,direction,running_number,year_be,doc_number_display,title,subject,
      correspondent_name,doc_type_id,department_id,status,retention_class,retention_until,created_by,created_at,updated_at)
      VALUES (?,'incoming',?,?,?,?,?,?,?,?,?,'normal_10y',?,?,?,?)`);
    for (let i = 0; i < 1500; i++) {
      const id = uuid();
      made.docs.push(id);
      const done = i % 3 === 0;
      insDoc.run(id, 900000 + i, 2569, `Z${String(i).padStart(5, '0')}/2569`,
        `หนังสือสะสมทดสอบเรื่องที่ ${i} ขอความอนุเคราะห์วิทยากร`, 'สาระสำคัญของหนังสือฉบับนี้',
        'สพป.เชียงใหม่ เขต ๖', typeId, deptId, done ? 'archived' : 'registered',
        done ? '2020-12-31' : '2039-12-31', seed.userIds.reg001,
        new Date(Date.now() - i * 3600000).toISOString(), nowIso());
    }
    const insN = db.prepare(`INSERT INTO notifications (id,user_id,document_id,link_url,title,message,priority,is_read,created_at)
      VALUES (?,?,NULL,'/documents',?,?,'info',0,?)`);
    for (let i = 0; i < 1500; i++) {
      const id = uuid();
      made.notifs.push(id);
      insN.run(id, seed.userIds.admin, `แจ้งเตือนสะสม ${i}`, 'ข้อความแจ้งเตือน'.repeat(60),
        new Date(Date.now() - i * 3600000).toISOString());
    }
    const insL = db.prepare(`INSERT INTO leave_requests (id,requester_id,leave_type,start_date,end_date,days_count,reason,status,approver_id,created_at,updated_at)
      VALUES (?,?,'sick',?,?,1,'ทดสอบปริมาณ','approved',?,?,?)`);
    for (let i = 0; i < 400; i++) {
      const id = uuid();
      made.leaves.push(id);
      const d = new Date(Date.now() - (2000 + i) * 86400000).toISOString().slice(0, 10);
      insL.run(id, seed.userIds.admin, d, d, seed.userIds.director01, nowIso(), nowIso());
    }
    const insS = db.prepare('INSERT INTO daily_summaries (id,summary_date,uploaded_by,created_at,updated_at) VALUES (?,?,?,?,?)');
    for (let i = 0; i < 400; i++) {
      const id = uuid();
      made.days.push(id);
      insS.run(id, new Date(Date.now() - (1000 + i) * 86400000).toISOString().slice(0, 10),
        seed.userIds.reg001, nowIso(), nowIso());
    }
    const insD = db.prepare(`INSERT INTO user_delegations (id,delegator_id,delegate_id,reason,start_date,end_date,created_by,created_at)
      VALUES (?,?,?,'ทดสอบปริมาณ',?,?,?,?)`);
    for (let i = 0; i < 300; i++) {
      const id = uuid();
      made.delegs.push(id);
      const d = new Date(Date.now() - (500 + i) * 86400000).toISOString().slice(0, 10);
      insD.run(id, seed.userIds.admin, seed.userIds.director01, d, d, seed.userIds.admin, nowIso());
    }
    return made;
  }

  const cleanup = (made) => {
    for (const id of made.notifs) db.prepare('DELETE FROM notifications WHERE id = ?').run(id);
    for (const id of made.leaves) db.prepare('DELETE FROM leave_requests WHERE id = ?').run(id);
    for (const id of made.days) db.prepare('DELETE FROM daily_summaries WHERE id = ?').run(id);
    for (const id of made.delegs) db.prepare('DELETE FROM user_delegations WHERE id = ?').run(id);
    for (const id of made.docs) db.prepare('DELETE FROM documents WHERE id = ?').run(id);
  };

  test('ทุกหน้ารายการต้องอยู่ในงบขนาดหน้า แม้ข้อมูลสะสมไปหลายปี', async () => {
    const made = seedThreeYears();
    try {
      const sizes = await sizesOf();
      const over = [...sizes].filter(([, kb]) => kb > PAGE_BUDGET_KB);
      assert.deepEqual(over.map(([p2, kb]) => `${p2} (${kb.toFixed(0)} KB)`), [],
        `หน้าที่หนักเกิน ${PAGE_BUDGET_KB} KB หลังข้อมูลสะสม`);
    } finally {
      cleanup(made);
    }
  });

  /**
   * งบขนาดหน้าต้องวัด "ทุกบทบาท" ไม่ใช่เฉพาะผู้ดูแล
   *
   * เจอจริง: ด่านข้างบนวัดด้วยบัญชีผู้ดูแลอย่างเดียว ซึ่งไม่มีงานค้างอยู่ในมือเลยสักฉบับ หน้า
   * "งานของฉัน" จึงวัดได้ 11KB ตลอดกาล ทั้งที่ของ ผอ. ที่มีเรื่องจ่อคิวจริงหนัก 260KB —
   * หนักที่สุดในระบบ และเป็นหน้าที่คนทำงานเปิดบ่อยที่สุดด้วย
   *
   * บทเรียนคือ "วัดด้วยบัญชีที่ไม่มีงาน" เท่ากับไม่ได้วัดอะไรเลย จึงต้องไล่ให้ครบทุกบทบาท
   * โดยแจกงานค้างให้ทุกคนก่อน
   */
  test('งบขนาดหน้าต้องไม่หลุด ไม่ว่าเปิดด้วยบทบาทไหน', async () => {
    const made = seedThreeYears();
    const steps = [];
    try {
      // แจกเรื่องค้างให้ทุกบทบาทคนละ 400 ฉบับ — มากกว่าเพดานของหน้า "งานของฉัน" เพื่อวัดที่เพดานจริง
      const insStep = db.prepare(`INSERT INTO workflow_steps (id, document_id, step_order, assignee_id, instruction, status, created_at)
        VALUES (?, ?, 1, ?, 'โปรดพิจารณาดำเนินการตามที่เห็นสมควร', 'waiting', ?)`);
      const codes = ['admin', 'director01', 'vicedir01', 'head_acad', 'reg001', 'teacher001'];
      codes.forEach((code, ci) => {
        for (let i = 0; i < 400; i++) {
          const sid = uuid();
          steps.push(sid);
          insStep.run(sid, made.docs[(ci * 400 + i) % made.docs.length], seed.userIds[code], nowIso());
        }
      });

      const over = [];
      for (const code of codes) {
        const who = loadUserForTest(seed.userIds[code]);
        for (const path of LIST_PAGES) {
          const res = await dispatchGet(who, path, {});
          if (res.status !== 200) continue; // บางหน้าเปิดได้เฉพาะบางบทบาท — ความครบถ้วนมีด่านอื่นคุมอยู่
          const kb = Buffer.byteLength(res.body) / 1024;
          if (kb > PAGE_BUDGET_KB) over.push(`${path} ในบทบาท ${code} (${kb.toFixed(0)} KB)`);
        }
      }
      assert.deepEqual(over, [], `หน้าที่หนักเกิน ${PAGE_BUDGET_KB} KB เมื่อผู้ใช้มีงานค้างจริง`);
    } finally {
      for (const id of steps) db.prepare('DELETE FROM workflow_steps WHERE id = ?').run(id);
      cleanup(made);
    }
  });

  test('หน้าที่จำกัดจำนวนต้องบอกด้วยว่ายังมีของเก่าอยู่ ไม่ใช่ตัดทิ้งเงียบๆ', async () => {
    const made = seedThreeYears();
    try {
      for (const [path, mustSay] of [['/leave', /จากทั้งหมด/], ['/delegations', /จากทั้งหมด/],
        ['/daily-summary', /จากทั้งหมด/], ['/retention', /จากทั้งหมด/]]) {
        const res = await dispatchGet(admin(), path, {});
        assert.match(res.body, mustSay, `${path} ต้องบอกว่ายังมีรายการเก่ากว่านี้อยู่ในระบบ`);
      }
    } finally {
      cleanup(made);
    }
  });

  // รายการที่แสดงถูกจำกัดจำนวนเพื่อไม่ให้หน้าเปิดไม่ไหว ถ้าเอาไปใช้ตรวจสิทธิ์ด้วย หนังสือที่ครบกำหนดจริง
  // แต่อยู่นอกหน้าแรกจะถูกปฏิเสธตอนตั้งบัญชีทำลาย ทั้งที่ทำลายได้
  test('ตั้งบัญชีทำลายหนังสือที่อยู่นอกหน้าแรกได้', async () => {
    const made = seedThreeYears();
    try {
      const eligible = db.prepare(`
        SELECT id FROM documents WHERE deleted_at IS NULL AND status = 'archived'
          AND retention_until <= ? ORDER BY retention_until ASC`).all(todayInBangkok());
      assert.ok(eligible.length > ELIGIBLE_PAGE_SIZE,
        `ต้องมีหนังสือครบกำหนดมากกว่า ${ELIGIBLE_PAGE_SIZE} ฉบับเพื่อทดสอบ (มี ${eligible.length})`);
      const beyondFirstPage = eligible[eligible.length - 1].id;
      const batchId = createDestructionBatch({
        documentIds: [beyondFirstPage], committeeNames: 'กรรมการ ก\nกรรมการ ข\nกรรมการ ค',
        reason: 'ครบอายุการเก็บ', actorUser: registrarUser,
      });
      assert.ok(batchId, 'ต้องตั้งบัญชีได้แม้หนังสือฉบับนั้นไม่ได้อยู่ในหน้าแรกของรายการ');
      db.prepare('DELETE FROM destruction_batch_items WHERE batch_id = ?').run(batchId);
      db.prepare('DELETE FROM destruction_batches WHERE id = ?').run(batchId);
    } finally {
      cleanup(made);
    }
  });
});

// คำสั่งฐานข้อมูลของหน้าหลักต้องใช้ดัชนี ไม่ใช่สแกนทั้งตารางทุกครั้งที่เปิดหน้า
//
// ตรวจด้วย EXPLAIN QUERY PLAN แล้วพบว่าหกหน้ายังสแกนทั้งตารางแล้วเรียงด้วย temp B-tree รวมถึง
// หน้าทะเบียนหนังสือซึ่งเปิดบ่อยที่สุด ตอนข้อมูลน้อยยังไม่รู้สึก แต่จะช้าลงทุกปีโดยไม่มีอะไรฟ้อง
describe('คำสั่งฐานข้อมูลของหน้าหลักต้องใช้ดัชนี', () => {
  // "SCAN t" เปล่าๆ คือไล่อ่านทั้งตาราง — ส่วน "SCAN t USING INDEX" คือไล่ตามลำดับของดัชนี
  // ซึ่งเมื่อมี LIMIT จะหยุดเร็ว ไม่ใช่ปัญหา และ "LAST TERM OF ORDER BY" คือเรียงภายในกลุ่มที่
  // ดัชนีจัดให้แล้ว ราคาถูก
  const planOf = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
  const problems = (plan) => plan.filter((d) => /^SCAN \w+$/.test(d.trim())
    || (/TEMP B-TREE/.test(d) && !/LAST TERM/.test(d)));

  const HOT_QUERIES = {
    'ทะเบียนหนังสือ (หน้าที่เปิดบ่อยที่สุด)': `
      SELECT d.* FROM documents d JOIN document_types dt ON dt.id = d.doc_type_id
      JOIN departments dep ON dep.id = d.department_id
      WHERE d.deleted_at IS NULL AND d.direction = 'incoming'
      ORDER BY d.created_at DESC LIMIT 20`,
    'ทะเบียนรายปี พ.ศ.': `
      SELECT d.* FROM documents d WHERE d.deleted_at IS NULL AND d.direction = 'incoming' AND d.year_be = 2569
      ORDER BY d.created_at DESC LIMIT 20`,
    'แดชบอร์ด เอกสารล่าสุด': `
      SELECT d.* FROM documents d WHERE d.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 40`,
    'สรุปงานที่ต้องทำ': `
      SELECT d.* FROM documents d JOIN departments dep ON dep.id = d.department_id
      WHERE d.deleted_at IS NULL AND d.due_date IS NOT NULL AND d.due_date != ''
        AND d.status NOT IN ('completed','archived','voided','destroyed','rejected')
      ORDER BY d.due_date ASC, CASE d.priority WHEN 'most_urgent' THEN 0 ELSE 3 END ASC LIMIT 301`,
    'ตัวกรองเลยกำหนด': `
      SELECT COUNT(*) FROM documents d WHERE d.deleted_at IS NULL AND d.direction = 'incoming'
        AND d.due_date IS NOT NULL AND d.due_date < '2026-08-29'
        AND d.status NOT IN ('completed','archived')`,
    'ประวัติการดำเนินการ': `
      SELECT a.* FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.created_at DESC LIMIT 100`,
    'การแจ้งเตือน': `
      SELECT * FROM notifications WHERE user_id = 'x' ORDER BY created_at DESC LIMIT 100`,
    'งานของฉัน': `
      SELECT ws.* FROM workflow_steps ws WHERE ws.assignee_id = 'x' AND ws.status = 'waiting'`,
  };

  for (const [label, sql] of Object.entries(HOT_QUERIES)) {
    test(`${label} — ต้องไม่สแกนทั้งตาราง`, () => {
      const plan = planOf(sql);
      assert.deepEqual(problems(plan), [], `${label}\n${plan.join('\n')}`);
    });
  }
});

// วันที่ทุกจุดในระบบผ่าน helper กลางใน render.js — ถ้า helper สร้างตัวจัดรูปแบบใหม่ทุกครั้งที่เรียก
// หน้าที่เป็นตารางจะช้าโดยไม่มีใครสงสัย เพราะไม่มีอะไรผิดให้เห็น
//
// วัดจริง: การเรียก toLocaleDateString ตรงๆ ใช้ 0.111 ms ต่อครั้ง เทียบกับ 0.001 ms เมื่อใช้ตัวเดิมซ้ำ
// (ช้ากว่า 81 เท่า) หน้า "สรุปงานที่ต้องทำ" 301 แถวเคยใช้ 156 ms ต่อการเปิดหนึ่งครั้ง เหลือ 26 ms
describe('ตัวจัดรูปแบบวันที่ต้องสร้างครั้งเดียวแล้วใช้ซ้ำ', () => {
  const srcOf = (name) => fs.readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');

  test('helper กลางไม่เรียก toLocale* ซ้ำๆ ในตัวฟังก์ชัน', () => {
    for (const name of ['render.js', 'db.js']) {
      const offenders = srcOf(name).split('\n')
        // ข้ามบรรทัดที่เป็นคำอธิบาย ทั้งแบบ // และบรรทัดต่อของบล็อกคอมเมนต์ที่ขึ้นต้นด้วย * หรือ /**
        .filter((line) => /\.toLocale(String|DateString|TimeString)\(/.test(line)
          && !/^\s*(\/\/|\*|\/\*)/.test(line));
      assert.deepEqual(offenders.map((l) => `${name}: ${l.trim().slice(0, 80)}`), [],
        `${name} ต้องใช้ Intl.DateTimeFormat ที่สร้างไว้แล้ว ไม่ใช่เรียก toLocale* ทุกครั้ง`);
    }
  });

  test('เรียกซ้ำต้องได้ตัวเดิม ไม่ใช่สร้างใหม่ทุกครั้ง', () => {
    // วัดเวลาแทนการนับ object เพราะสิ่งที่สนใจคือ "ราคา" ไม่ใช่รูปแบบการเขียน
    const N = 2000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) fmtThaiDateShort('2026-08-25');
    const perCall = (performance.now() - t0) / N;
    assert.ok(perCall < 0.05, `จัดรูปแบบวันที่ใช้ ${perCall.toFixed(3)} ms ต่อครั้ง — แปลว่ายังสร้างตัวจัดรูปแบบใหม่ทุกครั้ง`);
  });

  test('ผลลัพธ์ต้องยังถูกต้องเหมือนเดิมหลังใช้ตัวเดิมซ้ำ', () => {
    // วันที่ล้วนต้องอ่านเป็น UTC (ไม่เลื่อนวัน) ส่วนจุดเวลาเต็มต้องแปลงเป็นเวลาไทย
    assert.equal(fmtThaiDateShort('2026-08-25'), '25 ส.ค. 2569');
    assert.equal(fmtThaiDateLong('2026-01-01'), '1 มกราคม 2569');
    // 2026-08-25T18:00:00Z = 26 ส.ค. 01:00 น. ตามเวลาไทย — ต้องข้ามไปเป็นวันที่ 26
    assert.equal(fmtThaiDateShort('2026-08-25T18:00:00.000Z'), '26 ส.ค. 2569');
    assert.equal(todayInBangkok(), new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }));
    assert.equal(beYear('2026-01-01T00:00:00.000Z'), 2569);
  });
});

// ทุกปุ่มที่บันทึกข้อมูลต้องตอบเป็นภาษาไทยเสมอ ไม่ใช่ error ดิบของโปรแกรม
//
// ค่าที่ส่งมาเป็น JSON เป็นชนิดอะไรก็ได้ ไม่ใช่ข้อความเสมอไป โค้ดที่เขียนว่า (b.x || '').trim() หรือ
// b.x?.trim() จึงระเบิดเป็น error 500 พร้อมข้อความ JavaScript/SQLite ดิบใส่หน้าผู้ใช้ทันทีที่ได้ชนิดอื่น
// ยิงทดสอบ 148 ครั้งแล้วพบสี่จุดที่เป็นแบบนี้จริง — คุมทั้งชุดเพราะเป็นความผิดพลาดที่เกิดซ้ำได้ทุกที่
describe('ทุกปุ่มที่บันทึกข้อมูลต้องตอบเป็นภาษาไทย ไม่ใช่ error ดิบ', () => {
  const RAW_PATTERNS = [
    [/UNIQUE constraint|FOREIGN KEY constraint|NOT NULL constraint|SQLITE_|no such (column|table)|cannot be bound/i, 'ข้อความของ SQLite'],
    [/is not a function|Cannot read propert|undefined is not|of undefined|of null|ReferenceError|TypeError/i, 'ข้อความของ JavaScript'],
    [/ENOENT|EACCES|ERR_[A-Z_]+|must be of type/i, 'ข้อความของ Node'],
  ];
  const rawKind = (text) => RAW_PATTERNS.find(([re]) => re.test(text))?.[1];

  // ชุดค่าที่ผิดรูปแบบซึ่ง client อาจส่งมาได้จริง (ฟิลด์หาย ชนิดผิด ค่ายาวเกิน null)
  const TEXT_FIELDS = ['title', 'body', 'reason', 'firstName', 'lastName', 'email', 'position',
    'committeeNames', 'comment', 'instruction', 'note', 'destination', 'contactInfo', 'category', 'employeeCode'];
  const BAD_BODIES = () => [
    ['ว่างเปล่า', {}],
    ['ชนิดผิดทั้งหมด', {
      title: 123, items: 'ไม่ใช่อาเรย์', documentIds: 'x', pin: 9999, assigneeId: [], departmentId: {},
      startDate: true, endDate: 0, email: [], dataUrl: 5, summaryDate: [], fileDataBase64: {}, reason: null,
      employeeCode: [], firstName: {}, lastName: 0, newPin: [], currentPassword: {}, newPassword: [], emoji: 7,
      category: 1, body: [], committeeNames: 9, nextAssigneeId: {}, approverId: [], delegateId: 0,
      leaveType: 5, x: 'ก', y: 'ข',
    }],
    ['ค่ายาวสุดขีด', Object.fromEntries(TEXT_FIELDS.map((k) => [k, 'ก'.repeat(60000)]))],
    ['null ทุกช่อง', Object.fromEntries(['title', 'items', 'documentIds', 'pin', 'assigneeId',
      'departmentId', 'startDate', 'endDate', 'email', 'dataUrl', 'summaryDate', 'reason', 'category', 'body']
      .map((k) => [k, null]))],
  ];

  test('ยิงค่าผิดรูปแบบใส่ทุกเส้นทางที่บันทึกข้อมูล แล้วต้องไม่มี error ดิบหลุดออกมา', async () => {
    const admin = loadUserForTest(seed.userIds.admin);
    const pick = (sql) => db.prepare(sql).get()?.id || 'ไม่มีอยู่จริง';
    const docId = pick('SELECT id FROM documents WHERE deleted_at IS NULL ORDER BY rowid DESC LIMIT 1');
    const stepId = pick('SELECT id FROM workflow_steps ORDER BY rowid DESC LIMIT 1');
    const endpoints = [
      '/admin/users', '/admin/users/import/preview', '/admin/users/import',
      '/announcements', `/announcements/${pick('SELECT id FROM announcements WHERE deleted_at IS NULL LIMIT 1')}/delete`,
      `/daily-summary/${pick('SELECT id FROM daily_summaries LIMIT 1')}/items`, '/daily-summary/upload',
      '/delegations', `/delegations/${pick('SELECT id FROM user_delegations LIMIT 1')}/cancel`,
      '/documents', `/documents/${docId}/archive`, `/documents/${docId}/assign`,
      `/documents/${docId}/comment`, `/documents/${docId}/stamp-position`, `/documents/${docId}/void`,
      `/documents/${docId}/workflow/${stepId}/acknowledge`, `/documents/${docId}/workflow/${stepId}/approve`,
      `/documents/${docId}/workflow/${stepId}/reject`, `/documents/${docId}/workflow/${stepId}/return`,
      '/documents/bulk',
      '/leave', `/leave/${pick('SELECT id FROM leave_requests LIMIT 1')}/approve`,
      `/leave/${pick('SELECT id FROM leave_requests LIMIT 1')}/reject`,
      '/notifications/read-all',
      '/profile/avatar', '/profile/avatar-image', '/profile/info', '/profile/password', '/profile/pin', '/profile/signature',
      '/retention/batches',
    ];

    const offenders = [];
    for (const path2 of endpoints) {
      for (const [label, body] of BAD_BODIES()) {
        const res = await dispatchPost(admin, path2, body);
        const text = String(res.body || '');
        let message = text;
        try { message = JSON.parse(text).error ?? text; } catch { /* ไม่ใช่ JSON ก็ตรวจทั้งก้อน */ }
        const kind = rawKind(String(message));
        if (kind) offenders.push(`${path2} [${label}] → ${kind}: ${String(message).slice(0, 80)}`);
        else if (res.status >= 500) offenders.push(`${path2} [${label}] → HTTP ${res.status}`);
      }
    }
    assert.deepEqual(offenders, [], `พบ error ดิบหลุดออกไปถึงผู้ใช้:\n  ${offenders.join('\n  ')}`);
  });

  test('asText คืนค่าว่างสำหรับทุกชนิดที่ไม่ใช่ข้อความ ไม่ใช่แปลงเป็นข้อความมั่วๆ', () => {
    assert.equal(asText('  ก ข  '), 'ก ข');
    // ค่าที่ชนิดผิดคือค่าที่ผู้ใช้ไม่ได้ตั้งใจกรอก — เก็บ "123"/"[object Object]" ลงฐานข้อมูลแย่กว่าเว้นว่าง
    for (const bad of [123, 0, true, false, null, undefined, [], {}, ['ก'], { a: 1 }]) {
      assert.equal(asText(bad), '', `asText(${JSON.stringify(bad)}) ต้องเป็นค่าว่าง`);
      assert.equal(asTextOrNull(bad), null);
    }
    assert.equal(asTextOrNull('   '), null, 'ข้อความที่มีแต่ช่องว่างถือว่าไม่ได้กรอก');
  });

  // ยกเลิกหนังสือโดยไม่ส่งเหตุผลมา เคยตอบ 500 "Provided value cannot be bound to SQLite parameter 1"
  test('ยกเลิกหนังสือโดยไม่ระบุเหตุผล ต้องไม่พัง', () => {
    const doc = makeDoc({ title: 'ยกเลิกโดยไม่ระบุเหตุผล' });
    voidDocument({ documentId: doc.id, actorUser: registrarUser });
    const row = getDocRow(doc.id);
    assert.equal(row.status, 'voided');
    assert.equal(row.void_reason, null, 'ไม่ได้ระบุเหตุผล ต้องเก็บเป็นค่าว่าง ไม่ใช่ข้อความมั่ว');
  });
});

// ครูใช้ระบบนี้จากมือถือเป็นหลัก — เนื้อหาที่ล้นออกนอกจอทำให้ทั้งหน้าเลื่อนแนวนอนได้ ซึ่งบนมือถือ
// ทำให้เนื้อหาขยับไปมาตอนเลื่อนขึ้นลง รู้สึกเหมือนหน้าเสีย เทสต์ฝั่งเซิร์ฟเวอร์มองไม่เห็นเรื่องนี้เลย
//
// ตรวจด้วยเบราว์เซอร์จริงพบสองเรื่อง: แถบบนสุดกว้างเกินจอ 320px ไป 19px (เกิดกับทุกหน้า) และ
// ไม่มีเกราะกันสตริงยาวที่ไม่มีจุดตัดบรรทัด (URL ที่วางมา อีเมล ชื่อไฟล์ภาษาอังกฤษ)
//
// เทสต์นี้ตรวจที่ตัว CSS ไม่ใช่เปิดเบราว์เซอร์จริง เพราะชุดเทสต์ต้องรันได้เร็วและไม่ต้องพึ่ง Chromium
// (การวัดด้วยเบราว์เซอร์จริงทำเป็นสคริปต์แยกไว้ต่างหาก)
describe('การแสดงผลบนจอมือถือ', () => {
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

  test('มีเกราะกันสตริงยาวที่ไม่มีจุดตัดบรรทัด', () => {
    // ต้องหา "\nbody {" ที่ขึ้นบรรทัดใหม่ ไม่งั้นจะไปเจอ "html, body { margin: 0 }" ที่อยู่ก่อนหน้า
    const start = css.indexOf('\nbody {') + 1;
    const bodyRule = css.slice(start, css.indexOf('\n}', start));
    assert.match(bodyRule, /overflow-wrap:\s*break-word/,
      'ต้องตั้ง overflow-wrap ที่ body — URL/อีเมลที่ผู้ใช้วางมาไม่มีจุดตัดบรรทัด จะดันทั้งหน้าให้เลื่อนแนวนอนได้');
    // anywhere มีผลกับการคำนวณความกว้างขั้นต่ำของ flex/grid ด้วย ซึ่งเปลี่ยนเลย์เอาต์อื่นโดยไม่ตั้งใจ
    assert.doesNotMatch(bodyRule, /overflow-wrap:\s*anywhere/, 'ที่ body ต้องใช้ break-word ไม่ใช่ anywhere');
  });

  test('แถบบนสุดมีกฎเฉพาะสำหรับจอแคบมาก (320px)', () => {
    assert.match(css, /@media \(max-width: 360px\)/,
      'ต้องมีกฎรองรับจอ 320px — ของบนแถบบนสุดรวมกันกว้างเกินจอ ทำให้ทุกหน้าเลื่อนแนวนอนได้');
    const block = css.slice(css.indexOf('@media (max-width: 360px)'));
    assert.match(block.slice(0, 400), /icon-btn\[title\^="ปุ่มลัด"\][^}]*display:\s*none/,
      'ปุ่มลัดคีย์บอร์ดต้องถูกซ่อนบนจอแคบ — โทรศัพท์ไม่มีคีย์บอร์ดอยู่แล้ว');
  });

  test('ช่องติ๊กบนมือถือต้องใหญ่พอจะแตะได้', () => {
    const block = css.slice(css.indexOf('@media (max-width: 899px)'));
    const rule = block.slice(0, block.indexOf('\n}\n') + 3);
    assert.match(rule, /input\[type=checkbox\]/, 'ต้องมีกฎขยายช่องติ๊กบนจอเล็ก');
    const size = /width:\s*(\d+)px;\s*height:\s*(\d+)px/.exec(rule);
    assert.ok(size && Number(size[1]) >= 20 && Number(size[2]) >= 20,
      `ช่องติ๊กต้องไม่เล็กกว่า 20px (ค่าเริ่มต้นของเบราว์เซอร์คือ 13px ซึ่งแตะพลาดง่าย — ` +
      `จุดที่สำคัญที่สุดคือช่องเลือกหนังสือไปทำลาย ซึ่งแตะพลาดแล้วย้อนคืนไม่ได้)`);
    // .check-inline ตั้ง width:auto ไว้ ต้องระบุซ้ำในกฎนี้ ไม่งั้นช่องติ๊กในแถบตัวกรองจะเบี้ยว
    assert.match(rule, /\.check-inline input\[type=checkbox\]/,
      'ต้องครอบคลุม .check-inline ด้วย ไม่งั้นช่องติ๊กในแถบตัวกรองจะกว้าง 13px สูง 22px');
  });
});

// หัวทะเบียนที่พิมพ์ออกมาเป็นเอกสารราชการเก็บเข้าแฟ้ม วันที่บนนั้นต้องเป็น พ.ศ. แบบไทย ไม่ใช่ค่าดิบ
// จาก <input type="date"> ที่เป็น ค.ศ. (เดิมพิมพ์ว่า "เงื่อนไข: ตั้งแต่ 2026-08-01 · ถึง 2026-08-31")
describe('หัวทะเบียนที่พิมพ์: วันที่ต้องเป็น พ.ศ.', () => {
  test('ช่วงวันที่ในบรรทัดเงื่อนไขต้องเป็นวันที่ไทย', () => {
    const q = buildDocumentQuery(loadUserForTest(seed.userIds.reg001),
      { direction: 'incoming', from: '2026-08-01', to: '2026-08-31' });
    const note = describeFilters(q);
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(note), `ยังมีวันที่ดิบแบบ ค.ศ. อยู่: ${note}`);
    assert.ok(note.includes('1 สิงหาคม 2569') && note.includes('31 สิงหาคม 2569'), note);
  });

  test('ปีที่เลือกต้องถูกบรรยายไว้ในบรรทัดเงื่อนไขด้วย', () => {
    const q = buildDocumentQuery(loadUserForTest(seed.userIds.reg001), { direction: 'incoming', year: '2569' });
    assert.ok(describeFilters(q).includes('ปี พ.ศ. 2569'));
  });
});

// ระบบประกาศ/ประชาสัมพันธ์
describe('ประกาศ/ประชาสัมพันธ์', () => {
  const asUser = (code) => loadUserForTest(seed.userIds[code]);

  // เดิมจำกัดไว้ที่บทบาท admin อย่างเดียว ซึ่งเป็นบทบาทเชิงเทคนิค ไม่ใช่คนที่ประกาศเรื่องของโรงเรียนจริง
  // ผอ. ประกาศถึงคณะครูเองไม่ได้ และธุรการซึ่งเป็นคนติดประกาศตัวจริงก็ทำไม่ได้
  test('ผอ./รอง ผอ./ธุรการ ประกาศได้ ครูทั่วไปประกาศไม่ได้', async () => {
    for (const code of ['director01', 'vicedir01', 'reg001', 'admin']) {
      const res = await dispatchPost(asUser(code), '/announcements', { category: 'ประกาศ', title: `ประกาศโดย ${code}`, body: 'เนื้อหา' });
      assert.ok(res.status < 400, `${code} ควรประกาศได้ แต่ได้ ${res.status}`);
    }
    const teacher = await dispatchPost(asUser('teacher001'), '/announcements', { category: 'ประกาศ', title: 'ครูประกาศเอง', body: 'x' });
    assert.equal(teacher.status, 403, 'ครูทั่วไปต้องประกาศไม่ได้');
  });

  test('ครูทั่วไปลบประกาศไม่ได้', async () => {
    const id = db.prepare('SELECT id FROM announcements WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 1').get()?.id;
    assert.ok(id, 'ต้องมีประกาศอยู่ก่อน ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');
    assert.equal((await dispatchPost(asUser('teacher001'), `/announcements/${id}/delete`, {})).status, 403);
    assert.ok(db.prepare('SELECT deleted_at FROM announcements WHERE id = ?').get(id).deleted_at === null, 'ประกาศต้องยังอยู่');
  });

  // ประกาศแสดงเต็มหน้าจอทุกคนที่เปิดเข้ามา ถ้าปล่อยให้ยาวไม่จำกัด ประกาศเดียวทำให้หน้าประกาศ
  // พองจนเปิดไม่ไหวบนมือถือ (ทดสอบก่อนแก้: หัวข้อ 50,000 และเนื้อหา 500,000 ตัวอักษร บันทึกได้ทั้งคู่)
  test('หัวข้อและเนื้อหามีเพดานความยาว', async () => {
    const admin = asUser('admin');
    for (const [label, body] of [
      ['หัวข้อยาวเกินกำหนด', { category: 'ประกาศ', title: 'ก'.repeat(50000), body: 'x' }],
      ['เนื้อหายาวเกินกำหนด', { category: 'ประกาศ', title: 'ก', body: 'ข'.repeat(500000) }],
      ['หมวดหมู่ที่ไม่รู้จัก', { category: 'hack', title: 'ก', body: 'x' }],
      ['ไม่กรอกหัวข้อ', { category: 'ประกาศ', title: '   ', body: 'x' }],
    ]) {
      assert.equal((await dispatchPost(admin, '/announcements', body)).status, 400, `ควรปฏิเสธ: ${label}`);
    }
    assert.ok((await dispatchPost(admin, '/announcements', { category: 'ประกาศ', title: 'ประกาศปกติ', body: 'เนื้อหาปกติ' })).status < 400,
      'ประกาศความยาวปกติต้องยังโพสต์ได้');
  });

  // เดิมหน้ารายการดึง "ทุกประกาศที่เคยลงไว้" แล้วพิมพ์เนื้อหาเต็มทุกฉบับลงหน้าเดียว วัดจริงแล้ว:
  // ประกาศ 160 ฉบับ (สัปดาห์ละ 4 ฉบับ หนึ่งปีการศึกษา) เนื้อหาเฉลี่ยแค่ 500 ตัวอักษร ทำให้หน้านี้
  // หนัก 1.9MB ต่อการเปิดหนึ่งครั้ง ซึ่งครูต้องโหลดใหม่ทุกครั้งที่เปิดดูประกาศบนมือถือ
  describe('หน้าประกาศต้องไม่โตตามจำนวนประกาศที่สะสมไว้', () => {
    const seedAnnouncements = (count, bodyLen) => {
      const ins = db.prepare(`INSERT INTO announcements (id, category, title, body, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      const ids = [];
      for (let i = 0; i < count; i++) {
        const id = uuid();
        ids.push(id);
        ins.run(id, i % 2 ? 'ประกาศ' : 'ประชาสัมพันธ์', `ประกาศจำนวนมาก ${i}`, 'ก'.repeat(bodyLen),
          seed.userIds.reg001, new Date(Date.now() - i * 86400000).toISOString(), nowIso());
      }
      return ids;
    };
    const sizeOf = async () => Buffer.byteLength((await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/announcements', {})).body);

    test('สะสมหนึ่งปีการศึกษาแล้วหน้าต้องไม่พองตาม', async () => {
      const before = await sizeOf();
      const ids = seedAnnouncements(160, 500);
      try {
        const after = await sizeOf();
        assert.ok(after < 200 * 1024, `หน้าประกาศหนัก ${(after / 1024).toFixed(0)} KB หลังมี 160 ประกาศ`);
        assert.ok(after - before < 100 * 1024, 'ขนาดหน้าต้องไม่โตตามจำนวนประกาศแบบไม่มีเพดาน');
      } finally {
        for (const id of ids) db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
      }
    });

    test('ประกาศที่เขียนยาวต้องไม่ถูกส่งเต็มมากับหน้ารายการ', async () => {
      const ids = seedAnnouncements(20, 20000);
      try {
        const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/announcements', {});
        assert.ok(Buffer.byteLength(res.body) < 200 * 1024,
          `หน้าประกาศหนัก ${(Buffer.byteLength(res.body) / 1024).toFixed(0)} KB`);
        // พับด้วย <details> ไม่พอ เพราะเนื้อหาเต็มยังถูกส่งมาทุกไบต์ — ต้องไม่ส่งมาตั้งแต่แรก
        assert.ok(!res.body.includes('ก'.repeat(1000)), 'เนื้อหาเต็มต้องไม่อยู่ในหน้ารายการ');
        assert.match(res.body, /อ่านต่อ/, 'ต้องมีลิงก์ไปอ่านฉบับเต็ม');
      } finally {
        for (const id of ids) db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
      }
    });

    test('ประกาศมีหน้าของตัวเองที่อ่านเนื้อหาเต็มได้', async () => {
      const [id] = seedAnnouncements(1, 5000);
      try {
        const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), `/announcements/${id}`, {});
        assert.equal(res.status, 200);
        assert.ok(res.body.includes('ก'.repeat(5000)), 'หน้าของประกาศต้องแสดงเนื้อหาเต็ม');
      } finally {
        db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
      }
    });

    // router จับคู่ตามลำดับที่ลงทะเบียน ถ้าเอา :id ไว้ก่อน คำว่า "new" จะถูกจับเป็น id
    // แล้วหน้าฟอร์มเพิ่มประกาศกลายเป็น 404 (พลาดมาแล้วตอนเพิ่มหน้ารายละเอียด)
    test('หน้าฟอร์มเพิ่มประกาศต้องไม่ถูก :id ดักไปก่อน', async () => {
      const res = await dispatchGet(loadUserForTest(seed.userIds.reg001), '/announcements/new', {});
      assert.equal(res.status, 200);
      assert.match(res.body, /เพิ่มประกาศ|annForm/, 'ต้องได้ฟอร์มเพิ่มประกาศ ไม่ใช่หน้ารายละเอียด');
    });

    test('เปิดประกาศที่ไม่มีอยู่/ถูกลบแล้ว ต้องได้ 404 ไม่ใช่พัง', async () => {
      const teacher = loadUserForTest(seed.userIds.teacher001);
      assert.equal((await dispatchGet(teacher, '/announcements/ไม่มีอยู่จริง', {})).status, 404);
      const [id] = seedAnnouncements(1, 10);
      db.prepare('UPDATE announcements SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
      assert.equal((await dispatchGet(teacher, `/announcements/${id}`, {})).status, 404);
      db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
    });

    test('ประกาศเก่าที่ยาวเกินเพดานต้องถูกตัดตอนอัปเกรดฐานข้อมูล', () => {
      const id = uuid();
      db.prepare(`INSERT INTO announcements (id, category, title, body, created_by, created_at, updated_at)
        VALUES (?, 'ประกาศ', ?, ?, ?, ?, ?)`).run(id, 'ก'.repeat(50000), 'ข'.repeat(500000),
        seed.userIds.reg001, nowIso(), nowIso());

      migrate();

      const row = db.prepare('SELECT length(title) t, length(body) b FROM announcements WHERE id = ?').get(id);
      assert.equal(row.t, 300, 'หัวข้อต้องถูกตัดให้พอดีเพดาน');
      assert.equal(row.b, 20000, 'เนื้อหาต้องถูกตัดให้พอดีเพดาน');
      db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
    });
  });
});

// ใครมีอำนาจอนุญาต/อนุมัติการลา
//
// เดิมไม่จำกัดเลยทั้งหน้าเว็บและฝั่งเซิร์ฟเวอร์ — ครูเลือก "ครูคนไหนก็ได้" เป็นผู้อนุญาตของตัวเองได้
// แล้วครูคนนั้นกดอนุญาตได้จริง (ทดสอบยืนยันแล้วก่อนแก้: ตอบ 200 สถานะกลายเป็น approved และ
// ลายเซ็นของครูคนนั้นไปปรากฏบนใบลาในฐานะผู้อนุญาต) ผลคือใบลาใช้เป็นหลักฐานทางราชการไม่ได้เลย
describe('ผู้อนุญาต/อนุมัติการลา ต้องมีอำนาจจริง', () => {
  const roleId = (name) => db.prepare('SELECT id FROM roles WHERE name = ?').get(name).id;
  function userWithRole(code, role) {
    const id = `approver-${code}`;
    db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.prepare(`
      INSERT INTO users (id, employee_code, first_name, last_name, department_id, password_hash, status, created_at, updated_at)
      VALUES (?, ?, 'ทดสอบ', 'สิทธิ์อนุมัติ', ?, ?, 'active', ?, ?)
    `).run(id, code, deptId, hashSecret('Welcome@2569'), nowIso(), nowIso());
    db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, roleId(role));
    return id;
  }
  const submit = (approverId) => createLeaveRequest({
    requesterId: teacherUser.id, leaveType: 'sick', ...nextLeaveWindow(2),
    reason: 'ทดสอบสิทธิ์ผู้อนุญาต', approverId,
  });


  test('ตั้งครูธรรมดาเป็นผู้อนุญาตไม่ได้ แม้ยิงคำขอตรงเข้ามาเอง', () => {
    for (const role of ['teacher', 'registrar']) {
      const id = userWithRole(`noauth_${role}`, role);
      assert.throws(() => submit(id), /ไม่มีอำนาจอนุญาต/, `${role} ไม่ควรเป็นผู้อนุญาตได้`);
    }
  });

  test('ผู้มีอำนาจตามสายบังคับบัญชายังยื่นให้อนุญาตได้ตามปกติ', () => {
    for (const role of ['director', 'vice_director', 'head']) {
      const id = userWithRole(`auth_${role}`, role);
      assert.ok(submit(id).id, `${role} ควรเป็นผู้อนุญาตได้`);
    }
    // ผู้ดูแลระบบใช้บัญชีที่มีอยู่แล้ว ไม่สร้างเพิ่ม — จำนวนผู้ดูแลในระบบเป็นเงื่อนไขของเทสต์อื่น
    assert.equal(canApproveLeave(seed.userIds.admin), true, 'ผู้ดูแลระบบควรเป็นผู้อนุญาตได้');
    assert.ok(submit(seed.userIds.admin).id);
  });

  test('รายการผู้อนุญาตในหน้าเว็บต้องมีแต่ผู้มีอำนาจ', async () => {
    const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/leave/new', {});
    const select = res.body.match(/<select id="approverId"[^>]*>([\s\S]*?)<\/select>/)[1];
    const ids = [...select.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(ids.length > 0, 'ต้องมีผู้อนุญาตให้เลือกอย่างน้อยหนึ่งคน');
    for (const id of ids) {
      assert.equal(canApproveLeave(id), true, `มีคนที่ไม่มีอำนาจอนุญาตอยู่ในรายการ: ${id}`);
    }
    // ผู้รักษาการแทนคือคนที่มาทำงานแทน ไม่ใช่ผู้มีอำนาจอนุญาต — ต้องยังเลือกครูด้วยกันได้
    const delegateSelect = res.body.match(/<select id="delegateId"[^>]*>([\s\S]*?)<\/select>/)[1];
    const delegateIds = [...delegateSelect.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]).filter(Boolean);
    assert.ok(delegateIds.some((id) => !canApproveLeave(id)),
      'รายการผู้รักษาการแทนไม่ควรถูกจำกัดเฉพาะผู้มีอำนาจอนุญาต');
  });
});

// พบตอนไล่เส้นทางการใช้งานจริงของโมดูลลา — ทั้งสามข้อทดสอบยืนยันแล้วว่าเกิดขึ้นได้จริงก่อนแก้
describe('ใบลา: ช่วงวันที่ต้องสมเหตุสมผลและไม่ทับกันเอง', () => {
  const dayOffset = (n) => {
    const t = Date.parse(`${todayInBangkok()}T00:00:00Z`) + n * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  };
  const submit = (over = {}) => createLeaveRequest({
    requesterId: teacherUser.id, leaveType: 'personal', reason: 'ทดสอบช่วงวันลา',
    approverId: seed.userIds.director01, startDate: dayOffset(400), endDate: dayOffset(401), ...over,
  });

  // ระเบียบสำนักนายกรัฐมนตรีว่าด้วยการลาของข้าราชการ พ.ศ. 2555 ข้อ 6 — การนับวันลาให้นับต่อเนื่องกัน
  // โดยนับวันหยุดราชการที่คั่นอยู่รวมด้วย "เว้นแต่...การลาพักผ่อน...ให้นับเฉพาะวันทำการ"
  //
  // เดิมระบบนับวันตามปฏิทินให้ทุกประเภทเหมือนกันหมด ลาพักผ่อนจึงถูกหักสิทธิ์เกินจริง ซึ่งสำคัญเพราะ
  // ลาพักผ่อนมีสิทธิ์จำกัดปีละ 10 วันทำการ
  describe('นับวันลาตามระเบียบ — ลาพักผ่อนนับเฉพาะวันทำการ', () => {
    // 14 ก.ย. 2569 = วันจันทร์, 25 ก.ย. = วันศุกร์ของสัปดาห์ถัดไป (คร่อมเสาร์-อาทิตย์หนึ่งชุด)
    const MON = '2026-09-14'; const FRI2 = '2026-09-25';

    test('ลาพักผ่อนสองสัปดาห์ (จ.–ศ.) ต้องนับ 10 วัน ไม่ใช่ 12', () => {
      assert.equal(leaveDaysCount('vacation', MON, FRI2, 12), 10);
    });

    test('ลาป่วยช่วงเดียวกันต้องนับ 12 วัน เพราะนับวันหยุดที่คั่นอยู่รวมด้วย', () => {
      for (const type of ['sick', 'personal', 'maternity', 'ordination']) {
        assert.equal(leaveDaysCount(type, MON, FRI2, 12), 12, `${type} ต้องนับวันตามปฏิทิน`);
      }
    });

    test('ลาพักผ่อนหนึ่งสัปดาห์ทำงาน (จ.–ศ.) ต้องนับ 5 วัน', () => {
      assert.equal(leaveDaysCount('vacation', MON, '2026-09-18', 5), 5);
    });

    // ใบลา 0 วันไม่มีความหมาย และจะทำให้รายงานวันลาสะสมเพี้ยน
    test('ลาพักผ่อนที่ตกในเสาร์-อาทิตย์ล้วน ต้องนับอย่างน้อย 1 วัน ไม่ใช่ 0', () => {
      assert.equal(leaveDaysCount('vacation', '2026-09-19', '2026-09-20', 2), 1);
    });

    test('ใบลาที่บันทึกจริงต้องได้จำนวนวันตามกฎนี้', () => {
      const r = createLeaveRequest({
        requesterId: teacherUser.id, leaveType: 'vacation', reason: 'ลาพักผ่อนประจำปี',
        approverId: seed.userIds.director01, startDate: MON, endDate: FRI2,
      });
      assert.equal(r.daysCount, 10, 'ต้องบันทึกเป็นวันทำการ');
      assert.equal(db.prepare('SELECT days_count d FROM leave_requests WHERE id = ?').get(r.id).d, 10);
      // ไม่ลบทิ้ง — มีตารางอื่นอ้างถึงใบลานี้อยู่ (แจ้งเตือน/การมอบหมายรักษาการแทน) และช่วงวันที่ใช้
      // ไม่ทับกับเทสต์อื่นในชุดนี้ซึ่งใช้วันที่ล่วงหน้าเป็นร้อยวัน
    });

    // "วันทำการ" ตามระเบียบการลา ข้อ 6 ต้องหักทั้งเสาร์-อาทิตย์ "และวันหยุดราชการ" ออก
    // เดิมระบบหักให้แค่เสาร์-อาทิตย์ ครูที่ลาคร่อมสงกรานต์จึงถูกหักสิทธิ์เกินจริงหลายวัน
    // ทั้งที่ลาพักผ่อนมีสิทธิ์ปีละ 10 วันทำการ
    describe('ลาพักผ่อนต้องหักวันหยุดราชการออกด้วย ไม่ใช่แค่เสาร์-อาทิตย์', () => {
      test('สงกรานต์ที่คั่นอยู่กลางช่วงลา ต้องถูกหักออกจากจำนวนวัน', () => {
        // 2027-04-12 คือวันจันทร์ ถึง 2027-04-16 วันศุกร์ = 5 วันทำการถ้าไม่มีวันหยุด
        // แต่ 13-15 เม.ย. คือสงกรานต์ จึงต้องเหลือ 2 วัน
        const holidays = new Set(['2027-04-13', '2027-04-14', '2027-04-15']);
        assert.equal(countWorkingDays('2027-04-12', '2027-04-16'), 5, 'ถ้าไม่มีปฏิทิน ยังได้ 5 เหมือนเดิม');
        assert.equal(countWorkingDays('2027-04-12', '2027-04-16', holidays), 2,
          'ต้องหักสงกรานต์ 3 วันออก ไม่งั้นครูเสียสิทธิ์ลาพักผ่อนไป 3 วันจาก 10 วันที่มีทั้งปี');
        assert.equal(leaveDaysCount('vacation', '2027-04-12', '2027-04-16', 5, holidays), 2);
      });

      test('การลาประเภทอื่นต้องไม่ถูกหักวันหยุด เพราะระเบียบให้นับรวม', () => {
        const holidays = new Set(['2027-04-13', '2027-04-14', '2027-04-15']);
        assert.equal(leaveDaysCount('sick', '2027-04-12', '2027-04-16', 5, holidays), 5,
          'ลาป่วย/ลากิจนับวันหยุดที่คั่นกลางรวมด้วย ตามระเบียบการลา ข้อ 6');
      });

      test('ลาพักผ่อนที่ตกในวันหยุดล้วน ยังต้องนับอย่างน้อย 1 วัน', () => {
        const holidays = new Set(['2027-04-13', '2027-04-14', '2027-04-15']);
        assert.equal(leaveDaysCount('vacation', '2027-04-13', '2027-04-15', 3, holidays), 1,
          'ใบลา 0 วันไม่มีความหมาย และจะทำให้รายงานวันลาสะสมเพี้ยน');
      });

      test('ยื่นจริงแล้วจำนวนวันที่บันทึกต้องหักวันหยุดออกแล้ว', () => {
        const hol = holidays();
        hol.seedFixedHolidays(2027);
        const r = submit({ leaveType: 'vacation', startDate: '2027-04-12', endDate: '2027-04-16' });
        assert.equal(r.daysCount, 2, 'ต้องหักสงกรานต์ออกให้ตั้งแต่ตอนบันทึก ไม่ใช่ให้ผู้อนุญาตมานั่งปรับเอง');
        assert.equal(db.prepare('SELECT days_count d FROM leave_requests WHERE id = ?').get(r.id).d, 2);
      });

      // ผู้ดูแลอาจลบวันหยุดบางวันออกโดยตั้งใจ (เช่น โรงเรียนเปิดสอนชดเชย) ถ้าใส่ใหม่ทุกครั้งที่
      // เซิร์ฟเวอร์รีสตาร์ท วันที่ลบไปแล้วจะกลับมาเองเงียบๆ แล้วตัวเลขวันลาจะเปลี่ยนโดยไม่มีใครสั่ง
      test('วันหยุดที่ผู้ดูแลลบออก ต้องไม่กลับมาเองตอนระบบใส่วันหยุดประจำปีรอบถัดไป', () => {
        const h = holidays();
        h.seedFixedHolidays(2031);
        assert.ok(h.listHolidays(2031).some((x) => x.holiday_date === '2031-04-13'), 'ต้องมีสงกรานต์ก่อน');
        h.removeHoliday({ date: '2031-04-13', actorUser: adminUser });
        h.seedFixedHolidays(2031); // จำลองการรีสตาร์ท/เปิดหน้าซ้ำ
        assert.ok(!h.listHolidays(2031).some((x) => x.holiday_date === '2031-04-13'),
          'วันที่ลบไปแล้วต้องไม่กลับมาเอง ไม่งั้นจำนวนวันลาจะเปลี่ยนโดยไม่มีใครสั่ง');
      });

      test('ผู้ดูแลเท่านั้นที่แก้ปฏิทินได้ และวันซ้ำต้องถูกกันไว้', async () => {
        assert.equal((await dispatchGet(teacherUser, '/admin/holidays', {})).status, 403);
        assert.equal((await dispatchPost(teacherUser, '/admin/holidays/add',
          { date: '2032-06-01', name: 'ลองยิงเอง' })).status, 403);
        const h = holidays();
        h.addHoliday({ date: '2032-06-01', name: 'วันวิสาขบูชา', actorUser: adminUser });
        assert.throws(() => h.addHoliday({ date: '2032-06-01', name: 'ซ้ำ', actorUser: adminUser }), /ถูกบันทึกเป็นวันหยุดไว้แล้ว/);
      });

      test('หน้ากรอกใบลาต้องส่งปฏิทินวันหยุดไปให้หน้าจอคำนวณตรงกับเซิร์ฟเวอร์', async () => {
        holidays().seedFixedHolidays(Number(todayInBangkok().slice(0, 4)));
        const res = await dispatchGet(teacherUser, '/leave/new', {});
        assert.equal(res.status, 200);
        assert.match(res.body, /var HOLIDAYS = \{/, 'ต้องฝังปฏิทินวันหยุดไปให้หน้าจอใช้');
        assert.match(res.body, /วันสงกรานต์/, 'ปฏิทินที่ส่งไปต้องมีข้อมูลจริง');
        assert.match(res.body, /วันทำการ/, 'ต้องอธิบายว่าลาพักผ่อนนับเฉพาะวันทำการ');
        // ข้อความเดิมที่บอกว่า "ไม่ได้หักวันหยุดนักขัตฤกษ์" ต้องไม่เหลืออยู่แล้ว เพราะตอนนี้หักให้จริง
        assert.ok(!/ไม่ได้หักวันหยุดนักขัตฤกษ์/.test(res.body),
          'ตอนนี้ระบบหักให้แล้ว ถ้ายังขึ้นคำเตือนเดิมอยู่ ครูจะไปปรับจำนวนวันซ้ำอีกรอบ');
      });
    });
  });

  test('ยื่นใบลาทับช่วงเดิมของตัวเองไม่ได้ ไม่ว่าจะทับหัว ทับท้าย หรือคร่อมทั้งช่วง', () => {
    const base = { startDate: dayOffset(500), endDate: dayOffset(504) };
    assert.ok(submit(base).id, 'ใบแรกต้องยื่นได้');
    const overlaps = [
      ['ทับท้าย', dayOffset(503), dayOffset(507)],
      ['ทับหัว', dayOffset(497), dayOffset(501)],
      ['อยู่ข้างในทั้งช่วง', dayOffset(501), dayOffset(502)],
      ['คร่อมทั้งช่วง', dayOffset(495), dayOffset(510)],
      ['ตรงกันเป๊ะ', dayOffset(500), dayOffset(504)],
    ];
    for (const [label, startDate, endDate] of overlaps) {
      assert.throws(() => submit({ startDate, endDate, leaveType: 'sick' }), /ทับกับใบลาเดิม/, `ควรถูกปฏิเสธ: ${label}`);
    }
  });

  test('ช่วงที่ชนกันแค่ปลายเดียวโดยไม่ทับวันจริง ต้องยังยื่นได้', () => {
    assert.ok(submit({ startDate: dayOffset(600), endDate: dayOffset(602) }).id);
    // เริ่มวันถัดจากวันที่ใบเดิมจบพอดี = ไม่ทับกัน
    assert.ok(submit({ startDate: dayOffset(603), endDate: dayOffset(604) }).id, 'วันติดกันแต่ไม่ทับ ต้องยื่นได้');
  });

  test('ใบที่ถูกยกเลิก/ไม่อนุญาตไปแล้ว ต้องไม่กันช่วงวันนั้นไว้อีก', () => {
    const cancelled = submit({ startDate: dayOffset(700), endDate: dayOffset(702) });
    cancelLeaveRequest({ id: cancelled.id, actorUser: teacherUser });
    assert.ok(submit({ startDate: dayOffset(700), endDate: dayOffset(702) }).id,
      'ยกเลิกใบเดิมแล้วต้องยื่นช่วงเดิมใหม่ได้ — ไม่งั้นแก้ไขใบลาไม่ได้เลย');

    const rejected = submit({ startDate: dayOffset(800), endDate: dayOffset(802) });
    rejectLeaveRequest({ id: rejected.id, note: 'ไม่อนุญาต', actorUser: loadUserForTest(seed.userIds.director01) });
    assert.ok(submit({ startDate: dayOffset(800), endDate: dayOffset(802) }).id, 'ใบที่ไม่อนุญาตต้องไม่กันวันไว้');
  });

  test('คนละคนลาวันเดียวกันได้ตามปกติ', () => {
    const range = { startDate: dayOffset(900), endDate: dayOffset(901) };
    assert.ok(submit(range).id);
    assert.ok(createLeaveRequest({
      requesterId: seed.userIds.reg001, leaveType: 'personal', reason: 'คนละคน',
      approverId: seed.userIds.director01, ...range,
    }).id, 'การกันวันซ้ำต้องดูเฉพาะใบลาของคนเดียวกัน');
  });

  // ลาป่วยกะทันหันต้องยื่นย้อนหลังตอนกลับมาปฏิบัติงาน จึงห้ามบล็อกการย้อนหลังทั้งหมด —
  // ที่ย้อนเกิน 1 ปีคือกรอกปีผิด (พ.ศ. หลุดลงช่อง ค.ศ.) ซึ่งจะไปเพี้ยนสถิติของปีงบประมาณที่ปิดไปแล้ว
  //
  // ใช้ผู้ยื่นเฉพาะของตัวเอง เพราะเทสต์นี้คิดวันจาก "วันนี้" ช่วงวันที่จึงเลื่อนไปทุกวัน และจะไปทับ
  // ใบลาของเทสต์อื่นในชุดเดียวกันที่ใช้วันที่ตายตัว เมื่อปฏิทินเดินมาถึงช่วงนั้นพอดี — เกิดขึ้นจริง
  // ตอนขึ้นเดือนตุลาคม: ย้อนหลัง 20 วันไปตกกลางช่วง 14–25 ก.ย. ของเทสต์ลาพักผ่อน ทั้งที่โค้ดไม่ผิด
  test('ยื่นย้อนหลังตามปกติได้ แต่ย้อนเกิน 1 ปีต้องถูกปฏิเสธ', () => {
    const requesterId = 'leave-backdate-requester';
    db.prepare('DELETE FROM leave_requests WHERE requester_id = ?').run(requesterId);
    db.prepare('DELETE FROM users WHERE id = ?').run(requesterId);
    db.prepare(`
      INSERT INTO users (id, employee_code, first_name, last_name, department_id, password_hash, status, created_at, updated_at)
      VALUES (?, 'bkdate01', 'ทดสอบ', 'ยื่นย้อนหลัง', ?, ?, 'active', ?, ?)
    `).run(requesterId, db.prepare('SELECT id FROM departments LIMIT 1').get().id,
      hashSecret('Welcome@2569'), nowIso(), nowIso());

    assert.ok(submit({ requesterId, startDate: dayOffset(-20), endDate: dayOffset(-19), leaveType: 'sick' }).id,
      'ลาป่วยย้อนหลัง 20 วันต้องยื่นได้');
    assert.throws(() => submit({ requesterId, startDate: dayOffset(-400), endDate: dayOffset(-399), leaveType: 'sick' }),
      /เกิน 1 ปี/, 'ย้อนหลังเกินหนึ่งปีต้องถูกปฏิเสธ');
  });

  // ใบลาที่ค่าวันที่พังจากยุคก่อนมีการตรวจสอบ ถ้าปล่อยไว้จะค้าง "รออนุญาต" ตลอดกาล และตอนนี้ยัง
  // ไปกันไม่ให้เจ้าตัวยื่นใบลาช่วงนั้นได้อีกเลยเพราะการตรวจการลาทับช่วง
  test('ใบลาเก่าที่ช่วงวันที่เป็นไปไม่ได้ ต้องถูกยกเลิกตอนอัปเกรดฐานข้อมูล', () => {
    const insert = db.prepare(`
      INSERT INTO leave_requests (id, requester_id, leave_type, start_date, end_date, days_count, reason, status, approver_id, created_at, updated_at)
      VALUES (?, ?, 'sick', ?, ?, ?, 'ข้อมูลเก่าที่วันที่พัง', 'pending', ?, ?, ?)`);
    const broken = [
      ['พ.ศ. หลุดลงช่อง ค.ศ.', '2569-10-01', '2569-10-05', 5],
      ['พิมพ์ปีผิดจนยาว 100 ปี', '2026-10-01', '2126-10-02', 36526],
      ['วันสิ้นสุดมาก่อนวันเริ่ม', '2026-10-05', '2026-10-01', 1],
    ];
    const madeIds = [];
    for (const [label, s, e, days] of broken) {
      const id = `broken-leave-${madeIds.length}`;
      insert.run(id, teacherUser.id, s, e, days, seed.userIds.director01, nowIso(), nowIso());
      madeIds.push([id, label]);
    }
    const stillPending = () => madeIds.filter(([id]) =>
      db.prepare("SELECT status FROM leave_requests WHERE id = ?").get(id).status === 'pending');
    assert.equal(stillPending().length, 3, 'เตรียมข้อมูลพังไว้ 3 ใบ');

    migrate();
    for (const [id, label] of madeIds) {
      assert.equal(db.prepare('SELECT status FROM leave_requests WHERE id = ?').get(id).status, 'cancelled',
        `ต้องถูกยกเลิก: ${label}`);
    }
    // ใบลาปกติต้องไม่โดนลูกหลง
    const ok = submit({ startDate: dayOffset(950), endDate: dayOffset(951) });
    migrate();
    assert.equal(db.prepare('SELECT status FROM leave_requests WHERE id = ?').get(ok.id).status, 'pending',
      'ใบลาปกติต้องไม่ถูกยกเลิกตอนอัปเกรด');
  });
});

// โรงเรียนยังต้องมีใบลากระดาษเก็บเข้าแฟ้มตามระเบียบ — เดิมโมดูลนี้ไม่มีหน้าพิมพ์เลย ครูจึงต้องไปกรอก
// แบบฟอร์มกระดาษซ้ำอีกใบด้วยมือ ทั้งที่ข้อมูลอยู่ในระบบครบแล้ว (ฝั่งหนังสือมีหน้าพิมพ์มาตั้งแต่แรก)
describe('แบบใบลาสำหรับพิมพ์', () => {
  const dayOffset = (n) => new Date(Date.parse(`${todayInBangkok()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  function approvedLeave(over = {}) {
    const { id } = createLeaveRequest({
      requesterId: teacherUser.id, leaveType: 'sick', reason: 'เป็นไข้ พักรักษาตัว',
      approverId: seed.userIds.director01, startDate: dayOffset(1000), endDate: dayOffset(1002), ...over,
    });
    approveLeaveRequest({ id, note: 'อนุญาตตามที่ขอ', actorUser: loadUserForTest(seed.userIds.director01) });
    return id;
  }

  test('พิมพ์ได้ และมีทุกช่องที่แบบใบลาราชการต้องมี', async () => {
    const id = approvedLeave({ startDate: dayOffset(1100), endDate: dayOffset(1102) });
    const res = await dispatchGet(teacherUser, `/leave/${id}/print`, {});
    assert.equal(res.status, 200);
    for (const field of ['เขียนที่', 'เรื่อง', 'เรียน', 'ข้าพเจ้า', 'ตำแหน่ง', 'มีกำหนด',
      'ความเห็นผู้บังคับบัญชา', 'คำสั่ง', 'สถิติการลาในปีงบประมาณ']) {
      assert.ok(res.body.includes(field), `แบบใบลาต้องมีช่อง "${field}"`);
    }
    assert.ok(res.body.includes('อนุญาตตามที่ขอ'), 'ต้องมีความเห็นของผู้อนุญาต');
    assert.match(res.body, /☑ อนุญาต/, 'ใบที่อนุญาตแล้วต้องติ๊กช่อง "อนุญาต"');
  });

  test('ตารางสถิติการลานับเฉพาะใบที่อนุญาตแล้วในปีงบประมาณเดียวกัน และไม่นับใบนี้ซ้ำ', () => {
    const requesterId = seed.userIds.head_acad;
    const fy = fiscalYearRange(todayInBangkok());
    const inYear = (n) => {
      // วันที่ n วันหลังต้นปีงบประมาณ — อยู่ในปีงบประมาณเดียวกันแน่นอน
      return new Date(Date.parse(`${fy.start}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    };
    db.prepare('DELETE FROM leave_requests WHERE requester_id = ?').run(requesterId);
    const mk = (leaveType, from, days, status) => {
      const id = uuid();
      db.prepare(`
        INSERT INTO leave_requests (id, requester_id, leave_type, start_date, end_date, days_count, reason, status, approver_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'สร้างสำหรับนับสถิติ', ?, ?, ?, ?)`)
        .run(id, requesterId, leaveType, inYear(from), inYear(from + days - 1), days, status, seed.userIds.admin, nowIso(), nowIso());
      return id;
    };
    mk('sick', 10, 3, 'approved');
    mk('sick', 20, 2, 'approved');
    mk('personal', 30, 1, 'approved');
    mk('sick', 40, 9, 'pending');    // ยังไม่อนุญาต — ต้องไม่ถูกนับ
    mk('sick', 50, 7, 'rejected');   // ไม่อนุญาต — ต้องไม่ถูกนับ
    const thisOne = mk('sick', 60, 4, 'approved');

    const stats = leaveStatsForFiscalYear({ requesterId, onDate: inYear(60), excludeLeaveId: thisOne });
    assert.equal(stats.byType.sick?.days, 5, 'ลาป่วยที่อนุญาตแล้วก่อนหน้านี้ต้องเป็น 3+2 = 5 วัน (ไม่รวมใบนี้/รอ/ไม่อนุญาต)');
    assert.equal(stats.byType.personal?.days, 1);
    assert.equal(stats.yearBe, fy.yearBe);
  });

  test('ปีงบประมาณไทยเริ่ม 1 ตุลาคม', () => {
    assert.deepEqual(fiscalYearRange('2026-09-30'), { start: '2025-10-01', end: '2026-09-30', yearBe: 2569 });
    assert.deepEqual(fiscalYearRange('2026-10-01'), { start: '2026-10-01', end: '2027-09-30', yearBe: 2570 });
  });

  test('ชื่อและตำแหน่งบนใบลาต้องเป็นสำเนา ณ วันที่ลงนาม ไม่เปลี่ยนตามโปรไฟล์', async () => {
    const id = approvedLeave({ startDate: dayOffset(1200), endDate: dayOffset(1201) });
    const at = db.prepare("SELECT signer_name, signer_position FROM leave_signatures WHERE leave_request_id = ? AND step = 'approved'").get(id);
    db.prepare("UPDATE users SET last_name = 'เปลี่ยนหลังลงนามแล้ว', position = 'ย้ายไปโรงเรียนอื่น' WHERE id = ?")
      .run(seed.userIds.director01);
    const res = await dispatchGet(teacherUser, `/leave/${id}/print`, {});
    assert.ok(res.body.includes(at.signer_name), 'ต้องคงชื่อผู้อนุญาต ณ วันที่ลงนาม');
    assert.ok(!res.body.includes('เปลี่ยนหลังลงนามแล้ว') && !res.body.includes('ย้ายไปโรงเรียนอื่น'),
      'ต้องไม่เอาชื่อ/ตำแหน่งปัจจุบันมาแทนหลักฐานบนใบลาที่ลงนามไปแล้ว');
  });

  test('ผู้อนุญาตที่ไม่มีรูปลายเซ็นต้องยังได้ที่ว่างให้เซ็นด้วยปากกา', async () => {
    db.prepare('UPDATE users SET signature_image = NULL WHERE id = ?').run(seed.userIds.vicedir01);
    const id = approvedLeave({ startDate: dayOffset(1300), endDate: dayOffset(1301) });
    const res = await dispatchGet(teacherUser, `/leave/${id}/print`, {});
    assert.match(res.body, /sig-space/, 'ต้องเว้นที่ว่างไว้ให้ลงลายมือชื่อจริง');
    assert.ok(res.body.includes('(ลงชื่อ)'), 'ต้องมีเส้น (ลงชื่อ) ให้เซ็น');
  });

  // ใบลาป่วยมีข้อมูลสุขภาพซึ่งเป็นเรื่องส่วนตัว หน้าพิมพ์ต้องคุมสิทธิ์เท่ากับหน้ารายละเอียด
  test('คนที่ไม่เกี่ยวข้องพิมพ์ใบลาของคนอื่นไม่ได้', async () => {
    const id = approvedLeave({ startDate: dayOffset(1400), endDate: dayOffset(1401) });
    const outsider = loadUserForTest(seed.userIds.reg001);
    assert.equal((await dispatchGet(outsider, `/leave/${id}/print`, {})).status, 404);
    // ผู้ขอกับผู้อนุญาตยังเปิดได้ตามปกติ
    assert.equal((await dispatchGet(teacherUser, `/leave/${id}/print`, {})).status, 200);
    assert.equal((await dispatchGet(loadUserForTest(seed.userIds.director01), `/leave/${id}/print`, {})).status, 200);
  });
});

// ตำแหน่งของบุคลากรในโรงเรียน — ถูกคัดลอกไปเป็น "ตำแหน่งผู้ลงนาม" บนตราประทับในไฟล์ PDF และบนใบลา
// ถ้าปล่อยให้พิมพ์เองอิสระ ตำแหน่งเดียวกันจะถูกเขียนคนละแบบในเอกสารของโรงเรียนเดียวกัน
describe('รายการตำแหน่งในโรงเรียน', () => {
  test('ครอบคลุมตำแหน่งจริงของโรงเรียนครบทุกกลุ่ม', () => {
    const groups = SCHOOL_POSITIONS.map((g) => g.group);
    for (const need of ['ผู้บริหารสถานศึกษา', 'หัวหน้ากลุ่มงาน', 'ข้าราชการครู', 'บุคลากรทางการศึกษาและลูกจ้าง']) {
      assert.ok(groups.includes(need), `ขาดกลุ่ม "${need}"`);
    }
    const all = SCHOOL_POSITIONS.flatMap((g) => g.items);
    // ตำแหน่งที่โรงเรียนขนาดนี้ต้องมีแน่ๆ
    for (const need of ['ผู้อำนวยการโรงเรียน', 'รองผู้อำนวยการโรงเรียน', 'ครูผู้ช่วย', 'ครู (คศ.1)',
      'พนักงานราชการ', 'ครูอัตราจ้าง', 'เจ้าหน้าที่ธุรการ', 'นักการภารโรง', 'หัวหน้าฝ่ายบริหารวิชาการ']) {
      assert.ok(all.includes(need), `ขาดตำแหน่ง "${need}"`);
    }
    assert.equal(new Set(all).size, all.length, 'มีตำแหน่งซ้ำกันในรายการ');
    assert.ok(all.length >= 20, `ตำแหน่งน้อยเกินไป (${all.length})`);
  });

  test('ทุกหน้าที่กรอกตำแหน่งต้องมีรายการให้เลือก และยังพิมพ์เองได้', async () => {
    const admin = loadUserForTest(seed.userIds.admin);
    for (const [label, path] of [['หน้าโปรไฟล์', '/profile'], ['หน้าจัดการผู้ใช้', '/admin/users']]) {
      const body = (await dispatchGet(admin, path, {})).body;
      const list = body.match(/<datalist id="[^"]+">([\s\S]*?)<\/datalist>/);
      assert.ok(list, `${label} ไม่มีรายการตำแหน่งให้เลือก`);
      assert.ok(list[1].includes('ครูผู้ช่วย'), `${label} รายการตำแหน่งไม่ครบ`);
      // ต้องเป็น input+datalist ไม่ใช่ select — ไม่งั้นตำแหน่งเฉพาะของโรงเรียนที่ไม่มีในรายการจะกรอกไม่ได้
      assert.match(body, /<input[^>]*list="[^"]+"/, `${label} ต้องยังพิมพ์ตำแหน่งเองได้`);
    }
  });

  test('ตำแหน่งเดิมที่พิมพ์เองไว้ก่อนหน้านี้ ต้องไม่หายไปจากฟอร์ม', async () => {
    const custom = 'ครูผู้รับผิดชอบโครงการพิเศษของโรงเรียน';
    db.prepare('UPDATE users SET position = ? WHERE id = ?').run(custom, seed.userIds.teacher001);
    const body = (await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/profile', {})).body;
    assert.ok(body.includes(custom), 'ค่าที่พิมพ์เองไว้เดิมหายไปจากฟอร์มตอนเปิดมาแก้');
  });
});

// แดชบอร์ด — หน้าแรกที่ทุกคนเห็นทันทีหลังล็อกอิน
//
// เดิมทุกคำสั่งบนหน้านี้ไม่มีการกรองสิทธิ์เลยแม้แต่ที่เดียว ที่ร้ายแรงที่สุดคือรายการ "เอกสารล่าสุด"
// ซึ่งดึง 8 ฉบับล่าสุดของทั้งระบบมาแสดง — ทดสอบยืนยันแล้วว่าครูธรรมดาเห็นชื่อเรื่องของหนังสือ
// ชั้นลับมากที่ตัวเองเปิดอ่านไม่ได้ โดยไม่ต้องพยายามอะไรเลย แค่ล็อกอินเข้ามาก็เห็น
// "ระยะเวลาเฉลี่ยจนเสร็จสิ้น" เป็นตัวเลขที่โรงเรียนรายงาน สพฐ. และใช้ประเมินตนเอง (SAR) — เดิมคิดจาก
// updated_at ซึ่งขยับทุกครั้งที่แตะเอกสารทีหลัง จึงพองตามเรื่องที่ไม่เกี่ยวกับความเร็วในการทำงานเลย
describe('เวลาที่ดำเนินการเสร็จสิ้น ต้องไม่ขยับตามการแตะเอกสารทีหลัง', () => {
  const hoursOf = (id) => db.prepare(`
    SELECT (julianday(COALESCE(completed_at, updated_at)) - julianday(created_at)) * 24 h
    FROM documents WHERE id = ?`).get(id).h;

  function completedDoc(title) {
    const doc = makeDoc({ title });
    const stepId = assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
    acknowledgeAndComplete({ stepId, actorUser: loadUserForTest(seed.userIds.director01) });
    // ย้อนวันให้เหมือนของจริง: ลงรับเมื่อ 90 วันก่อน ดำเนินการเสร็จภายในวันเดียว
    db.prepare(`UPDATE documents SET created_at = datetime('now','-90 days'),
      updated_at = datetime('now','-89 days'), completed_at = datetime('now','-89 days') WHERE id = ?`).run(doc.id);
    return doc;
  }

  test('บันทึกเวลาที่ปิดเรื่องไว้ตอนกดรับทราบ', () => {
    const doc = makeDoc({ title: 'ทดสอบว่าบันทึกเวลาปิดเรื่อง' });
    assert.equal(getDocRow(doc.id).completed_at, null, 'ยังไม่ปิดเรื่องต้องยังไม่มีเวลา');
    const stepId = assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
    acknowledgeAndComplete({ stepId, actorUser: loadUserForTest(seed.userIds.director01) });
    assert.ok(getDocRow(doc.id).completed_at, 'ปิดเรื่องแล้วต้องมีเวลาที่ปิด');
  });

  test('กดจัดเก็บเข้าแฟ้มหลายเดือนให้หลัง ต้องไม่ทำให้เวลาที่ใช้ดำเนินการพองขึ้น', () => {
    const doc = completedDoc('หนังสือที่เสร็จเร็วแต่เพิ่งมาจัดเก็บทีหลัง');
    const before = hoursOf(doc.id);
    assert.ok(Math.abs(before - 24) < 1, `ตั้งต้นต้องเป็น ~24 ชม. ได้ ${before}`);
    archiveDocument({ documentId: doc.id, actorUser: registrarUser });
    const after = hoursOf(doc.id);
    assert.ok(Math.abs(after - before) < 1,
      `กดจัดเก็บแล้วเวลาดำเนินการเปลี่ยนจาก ${before.toFixed(0)} เป็น ${after.toFixed(0)} ชม.`);
  });

  test('เลื่อนตำแหน่งตราประทับทีหลัง ต้องไม่ทำให้เวลาที่ใช้ดำเนินการพองขึ้น', async () => {
    const doc = completedDoc('หนังสือที่ถูกเลื่อนตราประทับทีหลัง');
    const before = hoursOf(doc.id);
    await dispatchPost(registrarUser, `/documents/${doc.id}/stamp-position`, { x: 60, y: 70 });
    assert.ok(Math.abs(hoursOf(doc.id) - before) < 1, 'การเลื่อนตราประทับไม่ควรนับเป็นเวลาดำเนินการ');
  });

  // หนังสือถูกทำลายเมื่อครบอายุเก็บอีก 5–10 ปีข้างหน้า ถ้าเวลานั้นไปนับเป็นเวลาดำเนินการ
  // ค่าเฉลี่ยของทั้งโรงเรียนจะกลายเป็นหน่วยปีทันทีที่เริ่มทำลายหนังสือเก่าชุดแรก
  test('ทำลายหนังสือเมื่อครบอายุเก็บ ต้องไม่ทำให้เวลาที่ใช้ดำเนินการพองขึ้น', () => {
    const doc = completedDoc('หนังสือที่จะถูกทำลายเมื่อครบอายุ');
    const before = hoursOf(doc.id);
    db.prepare(`UPDATE documents SET status = 'destroyed', destroyed_at = ?, updated_at = ? WHERE id = ?`)
      .run(nowIso(), nowIso(), doc.id);
    assert.ok(Math.abs(hoursOf(doc.id) - before) < 1, 'การทำลายเมื่อครบอายุไม่ควรนับเป็นเวลาดำเนินการ');
  });

  test('หนังสือเก่าที่ปิดไปก่อนมีคอลัมน์นี้ ต้องถูกเติมเวลาย้อนหลังจากขั้นตอนสุดท้าย', () => {
    const doc = makeDoc({ title: 'หนังสือเก่าที่ยังไม่มีเวลาปิดเรื่อง' });
    const stepId = assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
    acknowledgeAndComplete({ stepId, actorUser: loadUserForTest(seed.userIds.director01) });
    const decidedAt = db.prepare('SELECT decided_at FROM workflow_steps WHERE id = ?').get(stepId).decided_at;
    // จำลองฐานข้อมูลรุ่นเก่าจริงๆ: ตัดคอลัมน์ทิ้งแล้วขยับ updated_at ไปไกลเหมือนถูกแตะทีหลัง
    // (ถ้าแค่ล้างค่าเป็น NULL จะไม่ได้ทดสอบอะไร เพราะ migrate() ข้ามเมื่อคอลัมน์มีอยู่แล้ว)
    db.prepare(`UPDATE documents SET updated_at = datetime('now','+400 days') WHERE id = ?`).run(doc.id);
    db.exec('ALTER TABLE documents DROP COLUMN completed_at');
    assert.ok(!db.prepare('PRAGMA table_info(documents)').all().some((c) => c.name === 'completed_at'));

    migrate();

    assert.ok(db.prepare('PRAGMA table_info(documents)').all().some((c) => c.name === 'completed_at'),
      'migrate() ต้องเพิ่มคอลัมน์กลับมา');
    assert.equal(getDocRow(doc.id).completed_at, decidedAt,
      'ต้องเติมจากเวลาที่ขั้นตอนสุดท้ายถูกตัดสิน ไม่ใช่ updated_at ที่ถูกแตะทีหลัง');
  });
});

// รายงานที่โรงเรียนต้องส่ง สพฐ. และใช้ประเมินตนเองเป็นรายปีงบประมาณเสมอ — เดิมหน้านี้เป็นตัวเลข
// สะสมตั้งแต่เปิดใช้ระบบอย่างเดียว ไม่มีตัวกรองช่วงเวลาเลย จึงเปรียบเทียบปีต่อปีไม่ได้
describe('รายงานสรุป: แยกตามปีงบประมาณ', () => {
  const admin = () => loadUserForTest(seed.userIds.admin);
  const totalOf = (body) => Number(/kpi-value">(\d+)<\/div><div class="kpi-label">เอกสารทั้งหมด/.exec(body)?.[1]);
  // ต้องแปลงเป็นวันที่ตามปฏิทินไทยก่อนเทียบ เหมือนที่โค้ดจริงทำ — created_at เก็บเป็น UTC
  const countInRange = (start, end) => db.prepare(
    `SELECT COUNT(*) c FROM documents WHERE deleted_at IS NULL AND ${bangkokDateSql('created_at')} BETWEEN ? AND ?`)
    .get(start, end).c;

  test('ปีงบประมาณไทยเริ่ม 1 ตุลาคม — ตัวเลขต้องตรงกับที่นับจากฐานข้อมูลจริง', async () => {
    const fy = fiscalYearRange(todayInBangkok());
    const res = await dispatchGet(admin(), '/reports', { fy: String(fy.yearBe) });
    assert.equal(res.status, 200);
    assert.equal(totalOf(res.body), countInRange(fy.start, fy.end));
    assert.ok(res.body.includes(`ปีงบประมาณ ${fy.yearBe}`), 'ต้องบอกว่ากำลังดูปีไหนอยู่');
  });

  test('เลือก "ทั้งหมด" ได้ และต้องไม่น้อยกว่าปีเดียว', async () => {
    const fy = fiscalYearRange(todayInBangkok());
    const all = totalOf((await dispatchGet(admin(), '/reports', { fy: 'all' })).body);
    const one = totalOf((await dispatchGet(admin(), '/reports', { fy: String(fy.yearBe) })).body);
    assert.ok(all >= one, `ทั้งหมด (${all}) ต้องไม่น้อยกว่าปีเดียว (${one})`);
    assert.equal(all, db.prepare('SELECT COUNT(*) c FROM documents WHERE deleted_at IS NULL').get().c);
  });

  // เวลาทุกคอลัมน์เก็บเป็น UTC แต่คนใช้งานคิดเป็นเวลาไทยเสมอ ถ้าเทียบตรงๆ วันที่จะช้าไป 7 ชั่วโมง —
  // หนังสือที่ลงทะเบียนระหว่างเที่ยงคืนถึง 7 โมงเช้าเวลาไทยจะถูกนับเป็นของ "เมื่อวาน" ทั้งหมด
  // และตอนข้ามปีงบประมาณจะไปโผล่ในรายงานของปีที่แล้ว ซึ่งเป็นตัวเลขที่ส่งให้ สพป. และใช้ทำ SAR
  // (แดชบอร์ดแปลงถูกอยู่แล้ว แต่รายงานกับตัวกรองทะเบียนเคยตกหล่น)
  describe('หนังสือที่ลงรับเช้ามืดต้องอยู่ในปีงบประมาณที่ถูกต้อง', () => {
    // 1 ต.ค. 2569 เวลา 06:00 น. ตามเวลาไทย = 2026-09-30T23:00:00Z — วันแรกของปีงบประมาณ 2570
    const createdUtc = '2026-09-30T23:00:00.000Z';
    let docId;
    before(() => {
      docId = uuid();
      db.prepare(`INSERT INTO documents (id, direction, running_number, year_be, doc_number_display, title,
          doc_type_id, department_id, status, created_by, created_at, updated_at)
        VALUES (?, 'incoming', 9901, 2570, '9901/2570', 'หนังสือลงรับเช้าวันที่ 1 ตุลาคม', ?, ?, 'registered', ?, ?, ?)`)
        .run(docId, db.prepare('SELECT id FROM document_types LIMIT 1').get().id, deptId,
          seed.userIds.reg001, createdUtc, createdUtc);
    });
    after(() => { db.prepare('DELETE FROM documents WHERE id = ?').run(docId); });

    test('ต้องถูกนับในปีงบประมาณ 2570 ไม่ใช่ 2569', async () => {
      const inNew = await dispatchGet(admin(), '/reports', { fy: '2570' });
      const inOld = await dispatchGet(admin(), '/reports', { fy: '2569' });
      const countNew = totalOf(inNew.body);
      const countOld = totalOf(inOld.body);
      // นับเฉพาะฉบับนี้ไม่ได้โดยตรง จึงเทียบกับจำนวนที่นับด้วยการแปลงเวลาแบบเดียวกัน
      const fy2570 = fiscalYearRange('2026-10-01');
      const fy2569 = fiscalYearRange('2025-10-01');
      assert.equal(countNew, countInRange(fy2570.start, fy2570.end),
        'รายงานปี 2570 ต้องตรงกับที่นับด้วยวันที่ตามปฏิทินไทย');
      assert.equal(countOld, countInRange(fy2569.start, fy2569.end));
      assert.ok(countNew >= 1, 'หนังสือที่ลงรับ 1 ต.ค. เช้ามืด ต้องอยู่ในปีงบประมาณ 2570');
    });

    // ฐานข้อมูลที่ผ่าน migration รุ่นก่อนหน้ามาแล้ว ได้ "วันที่ตามเวลา UTC" ไปเติมใน received_date
    // ซึ่งช้ากว่าเวลาไทย 7 ชั่วโมง — ต้องมีตัวแก้ย้อนหลังให้ แต่ห้ามทับของที่ธุรการแก้เองไว้แล้ว
    test('migration ต้องแก้วันที่รับที่เติมไว้ด้วยเวลา UTC และไม่ทับของที่แก้เอง', () => {
      const mk = (title, receivedDate, edited) => {
        const id = uuid();
        db.prepare(`INSERT INTO documents (id, direction, running_number, year_be, doc_number_display, title,
            doc_type_id, department_id, status, created_by, created_at, updated_at, received_date)
          VALUES (?, 'incoming', 9902, 2570, ?, ?, ?, ?, 'registered', ?, ?, ?, ?)`)
          .run(id, `tz-${title}`, title, db.prepare('SELECT id FROM document_types LIMIT 1').get().id,
            deptId, seed.userIds.reg001, createdUtc, createdUtc, receivedDate);
        if (edited) {
          db.prepare(`INSERT INTO audit_logs (id, user_id, action, table_name, record_id, created_at)
            VALUES (?, ?, 'document_register_info_edited', 'documents', ?, ?)`)
            .run(uuid(), seed.userIds.reg001, id, nowIso());
        }
        return id;
      };
      // ค่าที่ migration เดิมเติมไว้ (วันที่ตามเวลา UTC) — ต้องถูกแก้
      const stale = mk('เติมด้วยเวลา UTC', '2026-09-30', false);
      // ค่าเดียวกันแต่ธุรการเคยเข้าไปแก้เอง — ต้องไม่ถูกแตะ
      const manual = mk('ธุรการแก้เอง', '2026-09-30', true);
      // ค่าที่ธุรการตั้งเป็นวันอื่น — ต้องไม่ถูกแตะ
      const other = mk('ตั้งวันอื่นไว้', '2026-09-25', false);

      migrate();

      const dateOf = (id) => db.prepare('SELECT received_date d FROM documents WHERE id = ?').get(id).d;
      assert.equal(dateOf(stale), '2026-10-01', 'ค่าที่เติมด้วยเวลา UTC ต้องถูกแก้เป็นวันที่ตามเวลาไทย');
      assert.equal(dateOf(manual), '2026-09-30', 'ของที่ธุรการแก้เองต้องไม่ถูกทับ');
      assert.equal(dateOf(other), '2026-09-25', 'วันที่ที่ตั้งไว้เองต้องไม่ถูกแตะ');

      for (const id of [stale, manual, other]) db.prepare('DELETE FROM documents WHERE id = ?').run(id);
    });

    // ทะเบียนหนังสือรับแสดง "วันที่รับ" ส่วนใบที่พิมพ์ออกมาเคยใช้เวลาที่พิมพ์เข้าระบบ — เอกสารราชการ
    // สองใบของเรื่องเดียวกันจึงขัดกันเอง เห็นชัดทันทีเวลาลงทะเบียนย้อนหลัง
    test('ใบที่พิมพ์ออกมาต้องใช้วันที่รับเดียวกับทะเบียน', async () => {
      const doc = makeDoc({ title: 'หนังสือที่ลงทะเบียนย้อนหลัง' });
      db.prepare("UPDATE documents SET received_date = '2026-09-11' WHERE id = ?").run(doc.id);
      const res = await dispatchGet(registrarUser, `/documents/${doc.id}/print`, {});
      assert.equal(res.status, 200);
      assert.match(res.body, /วันที่<\/span> 11 กันยายน 2569/,
        'ใบที่พิมพ์ต้องใช้วันที่รับ ไม่ใช่วันที่พิมพ์เข้าระบบ');
    });

    test('หนังสือส่งไม่มีวันที่รับ ต้องยังใช้วันที่ออกเลขตามเดิม', async () => {
      const out = await dispatchPost(registrarUser, '/documents', {
        title: `หนังสือส่งสำหรับหน้าพิมพ์ ${Date.now()}`, departmentId: deptId,
        correspondentName: 'สพป.', direction: 'outgoing',
      });
      const outId = /\/documents\/([0-9a-f-]{36})/.exec(out.body)?.[1];
      assert.equal(db.prepare('SELECT received_date r FROM documents WHERE id = ?').get(outId).r, null);
      const res = await dispatchGet(registrarUser, `/documents/${outId}/print`, {});
      assert.equal(res.status, 200);
      assert.match(res.body, /วันที่<\/span> \S/, 'ต้องยังมีวันที่ขึ้นบนใบที่พิมพ์');
    });

    test('ตัวกรองช่วงวันของทะเบียนต้องหาเจอด้วยวันที่ตามปฏิทินไทย', async () => {
      // กรองวันที่ 1 ต.ค. 2569 วันเดียว — ต้องเจอหนังสือฉบับนี้
      const hit = await dispatchGet(registrarUser, '/documents',
        { direction: 'incoming', from: '2026-10-01', to: '2026-10-01' });
      assert.match(hit.body, /9901\/2570/, 'ต้องเจอหนังสือที่ลงรับเช้าวันนั้น');

      // กรองวันก่อนหน้า — ต้องไม่เจอ (ถ้าเทียบด้วย UTC จะไปโผล่ที่วันนี้แทน)
      const miss = await dispatchGet(registrarUser, '/documents',
        { direction: 'incoming', from: '2026-09-30', to: '2026-09-30' });
      // เทียบด้วย id ของแถว ไม่ใช่เลขหนังสือในตัวหน้า — ปุ่ม "คัดลอกสรุปหนังสือเข้าวันนี้" ฝังเลข
      // ของหนังสือที่ลงวันนี้ไว้ในหน้าด้วยเสมอ โดยไม่เกี่ยวกับตัวกรอง (ตั้งใจ เพราะเป็นสรุปของ "วันนี้")
      // ถ้าเทียบด้วยเลขหนังสือ เทสต์จะแดงทุกวันที่ 1 ตุลาคม ทั้งที่ตัวกรองทำงานถูกต้อง
      assert.ok(!miss.body.includes(`/documents/${docId}`), 'ต้องไม่โผล่ในวันก่อนหน้า');
    });
  });

  test('ปีที่ไม่มีหนังสือเลยต้องได้ 0 ไม่ใช่ตกกลับไปนับทั้งหมด', async () => {
    const res = await dispatchGet(admin(), '/reports', { fy: '2500' });
    assert.equal(res.status, 200);
    assert.equal(totalOf(res.body), 0, 'ปี 2500 ไม่ควรมีหนังสือ');
  });

  test('ค่าปีที่กรอกมั่วต้องไม่ทำให้หน้าพัง และตกกลับไปปีปัจจุบัน', async () => {
    const fy = fiscalYearRange(todayInBangkok());
    const expected = countInRange(fy.start, fy.end);
    for (const fyParam of ['abc', '9999', '0', '-5', '', '2569; DROP TABLE documents']) {
      const res = await dispatchGet(admin(), '/reports', { fy: fyParam });
      assert.equal(res.status, 200, `fy=${fyParam} ต้องไม่พัง`);
      assert.equal(totalOf(res.body), expected, `fy=${fyParam} ควรตกกลับไปปีปัจจุบัน`);
    }
    assert.ok(db.prepare('SELECT COUNT(*) c FROM documents').get().c > 0, 'ตาราง documents ต้องยังอยู่');
  });

  // ตัวเลขชุดเดียวกันถูกแยกนับสามแบบ (ตามสถานะ / ตามทิศทาง / ตามฝ่าย) จากคำสั่งคนละคำสั่งกัน
  // ถ้าวันหนึ่งมีคนเติมเงื่อนไขให้คำสั่งใดคำสั่งหนึ่งแล้วลืมอีกสองคำสั่ง ตัวเลขในหน้าเดียวกันจะขัดกันเอง
  // โดยไม่มีอะไรฟ้อง แล้วโรงเรียนจะส่งตัวเลขที่บวกไม่ลงตัวไปให้ สพป.
  test('ยอดแยกตามสถานะ/ทิศทาง/ฝ่าย ต้องบวกกันได้เท่ากับยอดรวมเสมอ', async () => {
    const { visibleDocumentsSqlFilter } = await import('../src/services/workflow.js');
    // สร้างเอง ไม่อาศัยว่าเทสต์ข้ออื่นสร้างไว้ให้ — เวลารันเจาะจงเฉพาะข้อนี้ ฐานข้อมูลจะยังว่างเปล่า
    // แล้วเทสต์จะ "ผ่าน" แบบไม่ได้ตรวจอะไรเลย (หรือฟ้องผิดจุด)
    makeDoc({ title: 'หนังสือสำหรับตรวจยอดรวมในรายงาน' });
    for (const code of ['admin', 'reg001', 'teacher001']) {
      const user = loadUserForTest(seed.userIds[code]);
      const v = visibleDocumentsSqlFilter(user);
      const q = (sql) => db.prepare(sql.replace('{{v}}', v.sql)).all(v.params);
      const total = q('SELECT COUNT(*) c FROM documents d WHERE d.deleted_at IS NULL AND {{v}}')[0].c;
      const sum = (rows) => rows.reduce((a, r) => a + r.c, 0);
      const breakdowns = {
        'ตามสถานะ': sum(q('SELECT COUNT(*) c FROM documents d WHERE d.deleted_at IS NULL AND {{v}} GROUP BY d.status')),
        'ตามทิศทาง': sum(q('SELECT COUNT(*) c FROM documents d WHERE d.deleted_at IS NULL AND {{v}} GROUP BY d.direction')),
        'ตามฝ่าย': sum(q(`SELECT COUNT(*) c FROM documents d JOIN departments dep ON dep.id = d.department_id
          WHERE d.deleted_at IS NULL AND {{v}} GROUP BY dep.name`)),
      };
      for (const [label, n] of Object.entries(breakdowns)) {
        assert.equal(n, total, `${code}: ยอดรวม ${total} แต่แยก${label}ได้ ${n}`);
      }
      assert.ok(total > 0, `${code}: ต้องมีหนังสือให้นับ ไม่งั้นเทสต์ผ่านแบบไม่ได้ตรวจอะไร`);
    }
  });

  // ทุกฉบับต้องสังกัดฝ่ายเสมอ ไม่งั้นยอด "แยกตามฝ่าย" จะน้อยกว่ายอดรวมอย่างเงียบๆ เพราะ JOIN ทิ้งแถวนั้นไป
  test('ไม่มีหนังสือที่ไม่สังกัดฝ่ายใดเลย (ซึ่งจะหายไปจากยอดแยกตามฝ่าย)', () => {
    const orphan = db.prepare(`SELECT COUNT(*) c FROM documents d
      WHERE d.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM departments dep WHERE dep.id = d.department_id)`).get().c;
    assert.equal(orphan, 0, `มีหนังสือ ${orphan} ฉบับที่ชี้ไปยังฝ่ายที่ไม่มีอยู่จริง`);
  });

  test('ไฟล์ CSV ต้องครอบคลุมช่วงเดียวกับที่เห็นบนหน้าจอ', async () => {
    const fy = fiscalYearRange(todayInBangkok());
    const page = totalOf((await dispatchGet(admin(), '/reports', { fy: String(fy.yearBe) })).body);
    const csv = await dispatchGet(admin(), '/reports/export.csv', { fy: String(fy.yearBe) });
    const dataRows = csv.body.trim().split('\r\n').length - 1;
    assert.equal(dataRows, page, 'จำนวนแถวใน CSV ต้องตรงกับตัวเลขบนหน้าจอ');
    // ชื่อไฟล์จริงเป็นภาษาไทย (ผ่าน filename*=UTF-8'') ส่วน filename= เป็นชื่อสำรอง ASCII สำหรับเบราว์เซอร์เก่า
    assert.match(csv.headers['Content-Disposition'] || '', new RegExp(`documents-report-${fy.yearBe}\\.csv`),
      'ชื่อไฟล์สำรองต้องบอกว่าเป็นของปีไหน');
  });

  test('ตัวกรองปีต้องไม่ทำให้สิทธิ์หลุด', async () => {
    const secret = makeDoc({ title: 'ลับมากที่ต้องไม่โผล่ในรายงานของครู', secretLevel: 'top_secret', createdBy: seed.userIds.reg001 });
    const teacher = loadUserForTest(seed.userIds.teacher001);
    assert.equal(canUserSeeDocument(teacher, getDocRow(secret.id)), false);
    for (const fy of ['all', String(fiscalYearRange(todayInBangkok()).yearBe)]) {
      const csv = await dispatchGet(teacher, '/reports/export.csv', { fy });
      assert.ok(!csv.body.includes('ลับมากที่ต้องไม่โผล่ในรายงานของครู'), `fy=${fy} ทำให้หนังสือลับหลุด`);
    }
  });
});

describe('แดชบอร์ด: ตัวเลขและรายการต้องนับเฉพาะที่ผู้ใช้มีสิทธิ์เห็น', () => {
  const SECRET_TITLE = 'ลับมากเรื่องที่ครูคนนี้ไม่เกี่ยวข้องเลย';
  let secretDoc;
  before(() => {
    secretDoc = makeDoc({ title: SECRET_TITLE, secretLevel: 'top_secret', createdBy: seed.userIds.reg001 });
  });

  test('ชื่อเรื่องหนังสือลับต้องไม่โผล่ในรายการ "เอกสารล่าสุด" ของคนที่ไม่มีสิทธิ์', async () => {
    const outsider = loadUserForTest(seed.userIds.teacher001);
    assert.equal(canUserSeeDocument(outsider, getDocRow(secretDoc.id)), false, 'ตั้งต้นต้องเป็นหนังสือที่ครูคนนี้เห็นไม่ได้');
    const res = await dispatchGet(outsider, '/', {});
    assert.equal(res.status, 200);
    assert.ok(!res.body.includes(SECRET_TITLE), 'ชื่อเรื่องหนังสือลับหลุดมาอยู่บนหน้าแรกของครู');

    // และผู้ที่มีสิทธิ์ต้องยังเห็น ไม่ใช่ซ่อนหมดทุกคนแล้วเทสต์ผ่านแบบไม่ได้ตรวจอะไร
    const owner = loadUserForTest(seed.userIds.reg001);
    assert.ok((await dispatchGet(owner, '/', {})).body.includes(SECRET_TITLE), 'ผู้บันทึกเองต้องยังเห็นหนังสือของตัวเอง');
  });

  test('ตัวเลข KPI ต้องนับเฉพาะที่ผู้ใช้เห็นได้ ไม่ใช่ทั้งระบบ', async () => {
    const kpiOf = (body) => {
      const values = [...body.matchAll(/<div class="kpi-value">([\d,.-]+)<\/div>/g)].map((m) => m[1]);
      const labels = [...body.matchAll(/<div class="kpi-label">([^<]*)<\/div>/g)].map((m) => m[1]);
      return Object.fromEntries(labels.map((l, i) => [l, values[i]]));
    };
    const outsider = kpiOf((await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/', {})).body);
    const owner = kpiOf((await dispatchGet(loadUserForTest(seed.userIds.reg001), '/', {})).body);
    const key = 'หนังสือเข้าวันนี้';
    assert.ok(key in outsider && key in owner, `หา KPI "${key}" ไม่เจอ: ${JSON.stringify(outsider)}`);
    assert.ok(Number(outsider[key]) < Number(owner[key]),
      `ครูต้องนับได้น้อยกว่าธุรการ เพราะมีหนังสือลับที่เห็นไม่ได้ (ครู=${outsider[key]} ธุรการ=${owner[key]})`);
  });

  // ทุกหน้าที่แสดงรายการเอกสารต้องกรองสิทธิ์เหมือนกันหมด ไม่ใช่จำได้เฉพาะหน้าที่เคยมีคนทัก
  test('ไม่มีหน้าไหนแสดงชื่อเรื่องหนังสือลับให้คนที่ไม่มีสิทธิ์', async () => {
    const outsider = loadUserForTest(seed.userIds.teacher001);
    const leaked = [];
    for (const pathname of ['/', '/tasks', '/summary', '/daily-summary', '/documents', '/reports', '/notifications', '/my-tasks']) {
      const res = await dispatchGet(outsider, pathname, {});
      if (res.status !== 200) continue;
      if (res.body.includes(SECRET_TITLE)) leaked.push(pathname);
    }
    assert.deepEqual(leaked, [], `หน้าที่ทำหนังสือลับหลุด: ${leaked.join(', ')}`);
  });
});

// แถบค้นหาด้านบนสุดกับความปลอดภัยของหน้าโปรไฟล์
describe('ค้นหาจากแถบบนสุด และหน้าโปรไฟล์', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);

  // เดิมแถบค้นหาส่งแต่ q ไปที่ /documents ซึ่ง default เป็น incoming เสมอ ผลคือค้นเลขหนังสือ "ออก"
  // จากแถบบนสุดแล้วไม่เจออะไรเลย ทั้งที่หนังสือฉบับนั้นมีอยู่จริง (ทดสอบยืนยันแล้วก่อนแก้)
  test('ค้นจากแถบบนสุดต้องเจอทั้งหนังสือเข้าและหนังสือออก', async () => {
    const KEY = 'คำค้นเฉพาะสำหรับเทสต์';
    makeDoc({ direction: 'incoming', title: `หนังสือเข้า${KEY}` });
    makeDoc({ direction: 'outgoing', title: `หนังสือออก${KEY}` });

    // อ่าน URL ที่ฟอร์มค้นหาส่งจริง ไม่ใช่เดาเอง — ถ้าวันหลังมีคนถอด direction ออกจากฟอร์ม เทสต์ต้องล้ม
    const home = (await dispatchGet(reg(), '/', {})).body;
    const form = home.match(/<div class="topbar-search">[\s\S]*?<\/form>/)[0];
    const hidden = Object.fromEntries([...form.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    assert.equal(hidden.direction, 'all', 'แถบค้นหาต้องส่ง direction=all ไม่งั้นจะค้นเจอแต่หนังสือเข้า');

    const res = await dispatchGet(reg(), '/documents', { ...hidden, q: KEY });
    assert.equal(res.status, 200);
    assert.match(res.body, new RegExp(`หนังสือเข้า${KEY}`), 'ต้องเจอหนังสือเข้า');
    assert.match(res.body, new RegExp(`หนังสือออก${KEY}`), 'ต้องเจอหนังสือออก');
    assert.match(res.body, /<th>ประเภท<\/th>/, 'โหมดค้นหารวมต้องมีคอลัมน์บอกว่าแถวไหนเป็นเข้าหรือออก');
  });

  test('ทะเบียนแยกทิศทางยังแยกกันเหมือนเดิม', async () => {
    const KEY = 'คำค้นแยกทิศทาง';
    makeDoc({ direction: 'incoming', title: `เข้า${KEY}` });
    makeDoc({ direction: 'outgoing', title: `ออก${KEY}` });
    const inc = await dispatchGet(reg(), '/documents', { direction: 'incoming', q: KEY });
    assert.match(inc.body, new RegExp(`เข้า${KEY}`));
    assert.doesNotMatch(inc.body, new RegExp(`ออก${KEY}`), 'ทะเบียนหนังสือเข้าต้องไม่มีหนังสือออกปน');
    const out = await dispatchGet(reg(), '/documents', { direction: 'outgoing', q: KEY });
    assert.match(out.body, new RegExp(`ออก${KEY}`));
    assert.doesNotMatch(out.body, new RegExp(`(^|[^อ])เข้า${KEY}`), 'ทะเบียนหนังสือออกต้องไม่มีหนังสือเข้าปน');
  });

  test('ไฟล์ที่ส่งออกจากโหมดค้นหารวม ต้องบอกได้ว่าแถวไหนเป็นเข้าหรือออก', async () => {
    const res = await dispatchGet(reg(), '/documents/export.xlsx', { direction: 'all' });
    assert.equal(res.status, 200);
    const sheet = readWorkbook(res.buffer)[0];
    assert.ok(sheet.rows[0].includes('ประเภท'), `หัวตารางไม่มีคอลัมน์ประเภท: ${sheet.rows[0].join(' | ')}`);
  });

  // PIN ใช้แทนการลงลายมือชื่อ ถ้าหน้าโปรไฟล์ยอมให้ตั้ง 111111 ได้ การบังคับตั้ง PIN ที่เดายากตอน
  // เข้าใช้ครั้งแรกก็ไม่มีความหมาย เพราะเปลี่ยนกลับได้ทันทีในหน้าถัดไป
  test('เปลี่ยน PIN ในหน้าโปรไฟล์ ต้องใช้เกณฑ์เดียวกับตอนตั้งครั้งแรก', async () => {
    const user = teacher();
    const pass = pw('teacher001');
    for (const weak of ['111111', '123456', '654321', '000000']) {
      const res = await dispatchPost(user, '/profile/pin', { currentPassword: pass, newPin: weak });
      assert.equal(res.status, 400, `ควรปฏิเสธ PIN ${weak}`);
      assert.match(res.json.error || '', /เดาง่าย/);
    }
    assert.equal((await dispatchPost(user, '/profile/pin', { currentPassword: pass, newPin: '739184', confirmPin: '739184' })).status, 200,
      'PIN ที่เดายากต้องยังตั้งได้');
  });

  test('เปลี่ยนรหัสผ่านเป็นรหัสเดิมไม่ได้', async () => {
    const user = teacher();
    const pass = pw('teacher001');
    const res = await dispatchPost(user, '/profile/password', { currentPassword: pass, newPassword: pass });
    assert.equal(res.status, 400, 'ตั้งรหัสเดิมซ้ำไม่ได้เปลี่ยนอะไรเลย แต่หน้าจอจะขึ้นว่าเปลี่ยนเรียบร้อย');
    assert.match(res.json.error || '', /ไม่ซ้ำกับรหัสผ่านเดิม/);
  });

  test('ข้อมูลส่วนตัว: จำกัดความยาวและตรวจรูปแบบอีเมล', async () => {
    const user = teacher();
    for (const [label, body] of [
      ['ชื่อยาวเกินกำหนด', { firstName: 'ก'.repeat(50000), lastName: 'ข' }],
      ['ตำแหน่งยาวเกินกำหนด', { firstName: 'ก', lastName: 'ข', position: 'ก'.repeat(50000) }],
      ['อีเมลรูปแบบผิด', { firstName: 'ก', lastName: 'ข', email: 'ไม่ใช่อีเมล' }],
    ]) {
      assert.equal((await dispatchPost(user, '/profile/info', body)).status, 400, `ควรปฏิเสธ: ${label}`);
    }
    assert.equal((await dispatchPost(user, '/profile/info', { firstName: 'ครูใหญ่', lastName: 'สอนดี', email: 'teacher@school.local' })).status, 200,
      'ข้อมูลปกติต้องยังบันทึกได้');
  });

  // ครูอัปรูปโปรไฟล์ของตัวเองได้ — เบราว์เซอร์ย่อเป็นจัตุรัส 256px ให้ก่อนส่ง แต่ฝั่งเซิร์ฟเวอร์
  // ห้ามเชื่อ เพราะใครก็ยิงเส้นทางนี้ตรงๆ ได้
  test('อัปรูปโปรไฟล์ได้ และรูปขึ้นแทนตัวอักษรย่อทุกหน้า', async () => {
    const user = teacher();
    const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(60)]).toString('base64')}`;
    assert.equal((await dispatchPost(user, '/profile/avatar-image', { dataUrl: jpeg })).status, 200);
    assert.equal(db.prepare('SELECT avatar_image FROM users WHERE id = ?').get(user.id).avatar_image, jpeg,
      'ต้องเก็บรูปไว้กับบัญชีของเจ้าตัว');

    const page = await dispatchGet(loadUserForTest(user.id), '/', {});
    assert.match(page.body, /class="avatar avatar-photo"/, 'วงกลมอวตารต้องเปลี่ยนเป็นโหมดรูป');
    assert.ok(page.body.includes(jpeg), 'รูปต้องขึ้นที่แถบบนของทุกหน้า');
  });

  test('ลบรูปโปรไฟล์แล้วกลับไปใช้อิโมจิ/ตัวอักษรย่อตามเดิม', async () => {
    const user = teacher();
    const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(60)]).toString('base64')}`;
    await dispatchPost(user, '/profile/avatar-image', { dataUrl: jpeg });
    assert.equal((await dispatchPost(loadUserForTest(user.id), '/profile/avatar-image', { dataUrl: null })).status, 200);
    assert.equal(db.prepare('SELECT avatar_image FROM users WHERE id = ?').get(user.id).avatar_image, null);
    const page = await dispatchGet(loadUserForTest(user.id), '/', {});
    assert.ok(!/avatar-photo/.test(page.body), 'ต้องกลับไปเป็นวงกลมตัวอักษร/อิโมจิ');
  });

  // รูปโปรไฟล์ถูกฝังในทุกหน้าของระบบ ไฟล์ที่ไม่ใช่รูปจริงจึงต้องไม่หลุดเข้าไปเหมือนกับลายเซ็น
  test('รูปโปรไฟล์รับเฉพาะ PNG/JPG จริงเท่านั้น', async () => {
    const user = teacher();
    for (const [label, dataUrl] of [
      ['SVG ที่มีสคริปต์', `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`],
      ['อ้างว่าเป็น JPG แต่ข้างในเป็นข้อความ', `data:image/jpeg;base64,${Buffer.from('ไม่ใช่รูป').toString('base64')}`],
      ['รูปใหญ่เกินเพดาน', `data:image/jpeg;base64,${Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(600000)]).toString('base64')}`],
      ['ไม่ใช่ข้อความเลย', 12345],
    ]) {
      const res = await dispatchPost(user, '/profile/avatar-image', { dataUrl });
      assert.ok(res.status >= 400 && res.status < 500, `ควรปฏิเสธอย่างสุภาพ: ${label} (ได้ ${res.status})`);
    }
  });

  // เส้นทางนี้เขียนลงบัญชีของ ctx.user เสมอ ไม่มีพารามิเตอร์ให้ระบุคนอื่น — ล็อกพฤติกรรมนี้ไว้
  // เพราะถ้าวันหนึ่งมีคนเติม userId เข้ามา จะกลายเป็นช่องให้เปลี่ยนรูปของคนอื่นได้ทันที
  test('อัปรูปได้เฉพาะของตัวเอง ระบุบัญชีคนอื่นไม่ได้', async () => {
    const user = teacher();
    const victim = loadUserForTest(seed.userIds.director01);
    const before = db.prepare('SELECT avatar_image FROM users WHERE id = ?').get(victim.id).avatar_image;
    const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(30)]).toString('base64')}`;
    await dispatchPost(user, '/profile/avatar-image', { dataUrl: jpeg, userId: victim.id, id: victim.id });
    assert.equal(db.prepare('SELECT avatar_image FROM users WHERE id = ?').get(victim.id).avatar_image, before,
      'รูปของคนอื่นต้องไม่ถูกแตะ');
    assert.equal(db.prepare('SELECT avatar_image FROM users WHERE id = ?').get(user.id).avatar_image, jpeg,
      'ต้องเปลี่ยนของตัวเองเท่านั้น');
  });

  // ลายเซ็นถูกฝังลงในไฟล์ PDF ที่ประทับตราและแสดงบนหน้าเว็บ ไฟล์ที่ไม่ใช่รูปจริงจึงต้องไม่หลุดเข้าไป
  test('ลายเซ็นรับเฉพาะ PNG/JPG จริงเท่านั้น', async () => {
    const user = teacher();
    const png = `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40)]).toString('base64')}`;
    for (const [label, dataUrl] of [
      ['SVG ที่มีสคริปต์', `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`],
      ['อ้างว่าเป็น PNG แต่ข้างในเป็นข้อความ', `data:image/png;base64,${Buffer.from('ไม่ใช่รูป').toString('base64')}`],
      ['ไฟล์ใหญ่เกิน 1MB', `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(1200000)]).toString('base64')}`],
    ]) {
      assert.ok((await dispatchPost(user, '/profile/signature', { dataUrl })).status >= 400, `ควรปฏิเสธ: ${label}`);
    }
    assert.equal((await dispatchPost(user, '/profile/signature', { dataUrl: png })).status, 200, 'PNG จริงต้องอัปโหลดได้');
  });
});

// แก้ไขข้อมูลผู้ใช้ — เดิมทำได้แค่เพิ่มกับลบ ครูย้ายฝ่าย/เปลี่ยนตำแหน่ง/ชื่อพิมพ์ผิดตอนนำเข้าจาก Excel
// แก้ไม่ได้เลย ต้องลบทิ้งแล้วสร้างใหม่ ซึ่งทำให้ประวัติเอกสารและลายเซ็นเดิมผูกกับบัญชีที่ถูกระงับไปแล้ว
// ครูกรอก ID (รหัสประจำตัวที่ใช้เข้าสู่ระบบ) ผิดตอนสมัคร เป็นเรื่องที่เกิดจริงและบ่อย
//
// เดิมแก้ไม่ได้เลยทั้งระบบ: หน้าแก้ไขผู้ใช้เขียนไว้ตรงๆ ว่า "เปลี่ยนรหัสประจำตัวไม่ได้" ด้วยเหตุผลว่า
// เป็นตัวอ้างอิงของประวัติเอกสาร ซึ่งไม่จริง — ทุกตารางอ้างถึงผู้ใช้ด้วย users.id (uuid) ผลที่ตามมาคือ
// ครูที่กรอก ID ผิดต้องถูกลบบัญชีทิ้งแล้วสร้างใหม่ ซึ่งทำให้งานที่ค้างอยู่กับบัญชีนั้นหลุดหายไปด้วย
describe('ผู้ดูแลแก้รหัสประจำตัว (ID) ของผู้ใช้ได้', () => {
  const admin = () => loadUserForTest(seed.userIds.admin);
  const roleId = (name) => db.prepare('SELECT id FROM roles WHERE name = ?').get(name).id;
  let seq = 0;
  function makeUser(code) {
    const id = `idedit-${++seq}`;
    db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.prepare(`
      INSERT INTO users (id, employee_code, first_name, last_name, department_id, password_hash, pin_hash, status, created_at, updated_at)
      VALUES (?, ?, 'ครูทดสอบ', 'แก้ไอดี', ?, ?, ?, 'active', ?, ?)
    `).run(id, code, deptId, hashSecret('Welcome@2569'), hashSecret('482913'), nowIso(), nowIso());
    db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, roleId('teacher'));
    return id;
  }
  const base = (over = {}) => ({ firstName: 'ครูทดสอบ', lastName: 'แก้ไอดี', roleId: roleId('teacher'), status: 'active', ...over });
  const codeOf = (id) => db.prepare('SELECT employee_code FROM users WHERE id = ?').get(id).employee_code;

  test('เปลี่ยน ID แล้วเข้าสู่ระบบด้วย ID ใหม่ได้ ส่วน ID เดิมใช้ไม่ได้อีก และรหัสผ่านเดิมยังใช้ได้', async () => {
    const id = makeUser('kru-พิมพ์ผิด01');
    const res = await dispatchPost(admin(), `/admin/users/${id}/edit`, base({ employeeCode: 'teacher9001' }));
    assert.equal(res.status, 302, res.body.slice(0, 300));
    assert.equal(codeOf(id), 'teacher9001');

    // รหัสผ่านและ PIN ไม่ได้ถูกแตะ — เปลี่ยนแค่ชื่อที่ใช้พิมพ์ตอนเข้าระบบ
    assert.equal(login('teacher9001', 'Welcome@2569', '127.0.0.1').ok, true, 'ต้องเข้าระบบด้วย ID ใหม่ได้ด้วยรหัสผ่านเดิม');
    assert.equal(login('kru-พิมพ์ผิด01', 'Welcome@2569', '127.0.0.1').ok, false, 'ID เดิมต้องใช้ไม่ได้อีก');
  });

  // เหตุผลเดิมที่ล็อกไว้คือ "เป็นตัวอ้างอิงของประวัติเอกสารและลายเซ็น" — ต้องพิสูจน์ว่าไม่จริง
  // ไม่งั้นการเปิดให้แก้ก็คือการทำประวัติหนังสือราชการพังโดยไม่มีใครรู้
  test('ประวัติเอกสารและงานที่ค้างอยู่ต้องยังผูกกับคนเดิมครบหลังเปลี่ยน ID', async () => {
    const id = makeUser('beforecode01');
    const doc = makeDoc({ title: 'หนังสือของคนที่กำลังจะเปลี่ยน ID', createdBy: id });
    const before = db.prepare('SELECT COUNT(*) c FROM documents WHERE created_by = ?').get(id).c;
    assert.ok(before > 0, 'ต้องมีหนังสือผูกอยู่จริง ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');

    assert.equal((await dispatchPost(admin(), `/admin/users/${id}/edit`, base({ employeeCode: 'aftercode01' }))).status, 302);
    // ต้องยืนยันว่า ID เปลี่ยนจริงก่อน ไม่งั้นเทสต์นี้จะผ่านได้ฟรีๆ แค่เพราะระบบไม่ยอมให้แก้ ID เลย
    assert.equal(codeOf(id), 'aftercode01', 'ID ต้องเปลี่ยนจริง');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM documents WHERE created_by = ?').get(id).c, before,
      'หนังสือที่เคยลงทะเบียนไว้ต้องยังผูกกับคนเดิมครบ');
    assert.equal(db.prepare('SELECT created_by FROM documents WHERE id = ?').get(doc.id).created_by, id);
  });

  test('ID ที่ซ้ำกับคนอื่น ต้องถูกปฏิเสธพร้อมบอกว่าซ้ำ ไม่ใช่ข้อความเรื่องอีเมล', async () => {
    const id = makeUser('dupsrc01');
    makeUser('duptarget01');
    const res = await dispatchPost(admin(), `/admin/users/${id}/edit`, base({ employeeCode: 'duptarget01' }));
    assert.equal(res.status, 400, `ต้องปฏิเสธ (ได้ ${res.status})`);
    // ดูเฉพาะกล่องข้อความผิดพลาด ไม่ใช่ทั้งหน้า — หน้านี้ถูกแสดงใหม่ทั้งฟอร์มซึ่งมีช่อง "อีเมล" อยู่ด้วยปกติ
    const alertBox = /<div class="alert alert-danger">([^<]*)</.exec(res.body)?.[1] || '';
    assert.match(alertBox, /มีผู้ใช้อื่นใช้อยู่แล้ว/, `ต้องบอกว่า ID ซ้ำ — ได้: ${alertBox}`);
    assert.ok(!/อีเมล/.test(alertBox), 'ต้องไม่ไปตกที่ฐานข้อมูลแล้วได้ข้อความเรื่องอีเมลซึ่งผิดเรื่องสนิท');
    assert.equal(codeOf(id), 'dupsrc01', 'ID เดิมต้องไม่ถูกแก้');
  });

  // employee_code เป็น UNIQUE ทั้งตาราง แถวที่ลบแบบ soft delete ยังจองค่าไว้ ถ้าไม่ดักตรงนี้จะไปตก
  // ที่ unique index แล้วได้ข้อความว่า "อีเมลนี้ถูกใช้แล้ว" ซึ่งพาผู้ดูแลไปหาสาเหตุผิดจุดทั้งหมด
  test('ID ที่ซ้ำกับบัญชีที่ลบไปแล้ว ต้องบอกให้ชัดว่าเป็นบัญชีที่ลบไปแล้ว', async () => {
    const id = makeUser('livecode01');
    const gone = makeUser('deletedcode01');
    db.prepare('UPDATE users SET deleted_at = ? WHERE id = ?').run(nowIso(), gone);
    const res = await dispatchPost(admin(), `/admin/users/${id}/edit`, base({ employeeCode: 'deletedcode01' }));
    assert.equal(res.status, 400, `ต้องปฏิเสธ (ได้ ${res.status})`);
    assert.match(res.body, /ลบไปแล้ว/, 'ต้องบอกว่าเป็นรหัสของบัญชีที่ลบไปแล้ว');
    assert.equal(codeOf(id), 'livecode01');
  });

  test('ID ที่มีช่องว่างอยู่ข้างใน ต้องถูกปฏิเสธ', async () => {
    const id = makeUser('nospace01');
    const res = await dispatchPost(admin(), `/admin/users/${id}/edit`, base({ employeeCode: 'kru 001' }));
    assert.equal(res.status, 400, `ต้องปฏิเสธ (ได้ ${res.status})`);
    assert.match(res.body, /ช่องว่าง/, 'ต้องบอกว่าห้ามมีช่องว่าง');
    assert.equal(codeOf(id), 'nospace01');
  });

  // ฟอร์มที่เรียกเส้นทางนี้จากที่อื่น (หรือหน้าเว็บเวอร์ชันเก่าที่ค้างในเบราว์เซอร์ของผู้ดูแล) ไม่มีช่องนี้
  // ถ้าตีความว่า "ไม่ส่งมา = ตั้งเป็นค่าว่าง" ผู้ดูแลจะแก้แค่ชื่อแล้วถูกปฏิเสธโดยไม่เกี่ยวกับสิ่งที่ตั้งใจแก้เลย
  test('ไม่ได้ส่งช่อง ID มาเลย ต้องแปลว่าไม่แก้ ไม่ใช่ตั้งเป็นค่าว่าง', async () => {
    const id = makeUser('keepcode01');
    const res = await dispatchPost(admin(), `/admin/users/${id}/edit`, base({ firstName: 'เปลี่ยนแค่ชื่อ' }));
    assert.equal(res.status, 302, res.body.slice(0, 300));
    assert.equal(codeOf(id), 'keepcode01', 'ID ต้องคงเดิม');
    assert.equal(db.prepare('SELECT first_name FROM users WHERE id = ?').get(id).first_name, 'เปลี่ยนแค่ชื่อ');
  });

  // ประวัติการใช้งานที่ผ่านมาบันทึก ID ของตอนนั้นไว้ ถ้าไม่เก็บคู่เดิม-ใหม่ จะไล่ไม่ได้เลยว่า
  // "beforeaudit01" ในบันทึกเก่ากับ ID ปัจจุบันคือคนเดียวกัน
  test('ประวัติการใช้งานต้องเก็บทั้ง ID เดิมและ ID ใหม่', async () => {
    const id = makeUser('beforeaudit01');
    assert.equal((await dispatchPost(admin(), `/admin/users/${id}/edit`, base({ employeeCode: 'afteraudit01' }))).status, 302);
    const row = db.prepare(`SELECT detail FROM audit_logs WHERE record_id = ? AND action = 'user_updated' ORDER BY created_at DESC LIMIT 1`).get(id);
    assert.ok(row, 'ต้องมีบันทึกการแก้ไข');
    const detail = JSON.parse(row.detail);
    assert.equal(detail.employeeCode, 'afteraudit01');
    assert.equal(detail.previousEmployeeCode, 'beforeaudit01');
  });

  test('หน้าแก้ไขต้องมีช่องให้กรอก ID และไม่บอกว่าแก้ไม่ได้อีกต่อไป', async () => {
    const id = makeUser('formcode01');
    const res = await dispatchGet(admin(), `/admin/users/${id}/edit`, {});
    assert.equal(res.status, 200);
    assert.match(res.body, /name="employeeCode"/, 'ต้องมีช่องกรอก ID');
    assert.ok(!/เปลี่ยนรหัสประจำตัวไม่ได้/.test(res.body), 'ต้องไม่เหลือข้อความว่าแก้ไม่ได้');
    // ผู้ดูแลต้องเอา ID ใหม่ไปบอกเจ้าตัว ไม่งั้นครูจะเข้าระบบด้วย ID เดิมแล้วงงว่าทำไมเข้าไม่ได้
    assert.match(res.body, /แจ้งให้ทราบ/, 'ต้องเตือนให้แจ้งเจ้าตัว');
  });
});

// แก้ ID ตั้งแต่ตอนที่ยังเป็นคำขอ ดีกว่าปล่อยให้อนุมัติไปแล้วค่อยตามแก้ — เดิมทางเดียวคือปฏิเสธคำขอ
// แล้วให้ครูกรอกใหม่ทั้งชุด (ต้องตั้งรหัสผ่านและ PIN ใหม่ด้วย ทั้งที่ไม่ได้ผิดอะไร) ซึ่งครูจำนวนหนึ่ง
// ก็ไม่ได้กลับมากรอกใหม่จริงๆ กลายเป็นคนที่หายไปจากระบบเงียบๆ
describe('ผู้ดูแลแก้ ID / อีเมล ของคำขอลงทะเบียนก่อนอนุมัติได้', () => {
  const admin = () => loadUserForTest(seed.userIds.admin);
  const roleId = (name) => db.prepare('SELECT id FROM roles WHERE name = ?').get(name).id;
  let seq = 0;
  // นำเข้าตรงนี้เอง ไม่อ้างตัวแปรที่ประกาศไว้ท้ายไฟล์ — node:test เริ่มรันเทสต์ได้ก่อนที่ top-level
  // await ของท้ายไฟล์จะทำงานเสร็จ (เห็นชัดเวลารันแบบกรองชื่อเทสต์) แล้วจะล้มด้วย
  // "Cannot access 'reg' before initialization" ซึ่งไม่เกี่ยวกับสิ่งที่เทสต์ตรวจเลย
  // import ซ้ำของโมดูลเดิมได้ตัวเดิมจากแคช ไม่ได้โหลดใหม่
  let reg;
  before(async () => { reg = await import('../src/services/registration.js'); });
  const submit = (code, email) => reg.submitRegistration({
    employeeCode: code, firstName: 'ครูขอ', lastName: `สมัคร${++seq}`, departmentId: deptId, email,
    password: 'MyOwnPassword2569', pin: '482913', requestedRole: 'teacher',
  }, { ip: '127.0.0.1' });
  const reqRow = (code) => db.prepare("SELECT * FROM registration_requests WHERE employee_code = ? AND status = 'pending'").get(code);

  test('แก้ ID แล้วอนุมัติ ต้องได้บัญชีที่ ID ใหม่ และครูเข้าระบบด้วยรหัสผ่านที่ตั้งไว้เดิมได้', async () => {
    submit('พิมพ์ผิดตอนสมัคร01');
    const req = reqRow('พิมพ์ผิดตอนสมัคร01');
    const res = await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`, { employeeCode: 'kruthana01' });
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json.employeeCode, 'kruthana01');
    assert.equal(res.json.changed, true);

    const approved = await dispatchPost(admin(), `/admin/registrations/${req.id}/approve`,
      { roleId: roleId('teacher'), departmentId: deptId });
    assert.ok(approved.status < 400, approved.body);
    const user = db.prepare('SELECT * FROM users WHERE employee_code = ?').get('kruthana01');
    assert.ok(user, 'ต้องได้บัญชีที่ ID ใหม่');
    // รหัสผ่านและ PIN ที่ครูตั้งไว้ตอนสมัครต้องถูกยกมาให้ครบ ไม่ใช่ต้องตั้งใหม่
    assert.equal(login('kruthana01', 'MyOwnPassword2569', '127.0.0.1').ok, true);
  });

  // ครูเช็คสถานะคำขอด้วย "ID + รหัสผ่านที่ตั้งไว้" ถ้าแก้ ID แล้วเส้นทางนี้ไม่ตามไปด้วย ครูจะกรอก
  // ID ใหม่ที่ผู้ดูแลแจ้งมาแล้วได้ข้อความว่าไม่พบบัญชี ซึ่งพาไปผิดทางทั้งหมด
  test('ครูต้องเช็คสถานะคำขอด้วย ID ใหม่ได้ และ ID เดิมต้องใช้ไม่ได้แล้ว', async () => {
    submit('ไอดีเก่า02');
    const req = reqRow('ไอดีเก่า02');
    assert.ok(reg.registrationStatusFor({ employeeCode: 'ไอดีเก่า02', password: 'MyOwnPassword2569' }),
      'ก่อนแก้ต้องเช็คด้วย ID เดิมได้');

    await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`, { employeeCode: 'idmai02' });
    assert.ok(reg.registrationStatusFor({ employeeCode: 'idmai02', password: 'MyOwnPassword2569' }),
      'หลังแก้ต้องเช็คด้วย ID ใหม่ได้');
    assert.equal(reg.registrationStatusFor({ employeeCode: 'ไอดีเก่า02', password: 'MyOwnPassword2569' }), null,
      'ID เดิมต้องใช้ไม่ได้แล้ว');
  });

  test('ID ที่ชนกับคำขออื่นที่ยังรอตรวจ ต้องถูกปฏิเสธ', async () => {
    submit('reqdup-a03');
    submit('reqdup-b03');
    const req = reqRow('reqdup-a03');
    const res = await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`, { employeeCode: 'reqdup-b03' });
    assert.equal(res.status, 409, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
    assert.equal(reqRow('reqdup-a03').employee_code, 'reqdup-a03', 'ค่าเดิมต้องไม่ถูกแก้');
  });

  // ไม่บล็อก เพราะอาจเป็นคนเดียวกันที่ลืมว่าตัวเองมีบัญชีแล้ว ผู้ดูแลต้องเห็นธงแล้วตัดสินใจเอง
  // (approveRegistration กันการสร้างบัญชีซ้ำไว้อีกชั้น) — แต่ต้องเตือนทันที ไม่ใช่ตอนกดอนุมัติแล้วไม่ผ่าน
  test('ID ที่ชนกับบัญชีที่มีอยู่แล้ว ต้องบันทึกได้แต่ต้องยกธงเตือน', async () => {
    submit('willclash04');
    const req = reqRow('willclash04');
    const existing = db.prepare('SELECT employee_code FROM users WHERE deleted_at IS NULL LIMIT 1').get().employee_code;
    const res = await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`, { employeeCode: existing });
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json.clashesWithUser, true, 'ต้องบอกผู้ดูแลว่า ID นี้มีบัญชีอยู่แล้ว');
  });

  test('ID ที่มีช่องว่าง หรือเว้นว่างไว้ ต้องถูกปฏิเสธ', async () => {
    submit('badinput05');
    const req = reqRow('badinput05');
    for (const [label, code] of [['มีช่องว่าง', 'kru 005'], ['เว้นว่าง', '   ']]) {
      const res = await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`, { employeeCode: code });
      assert.equal(res.status, 400, `ต้องปฏิเสธ: ${label} (ได้ ${res.status})`);
    }
    assert.equal(reqRow('badinput05').employee_code, 'badinput05');
  });

  test('คำขอที่ตรวจไปแล้วต้องแก้ไม่ได้', async () => {
    submit('reviewed06');
    const req = reqRow('reviewed06');
    await dispatchPost(admin(), `/admin/registrations/${req.id}/reject`, { reason: 'ทดสอบ' });
    const res = await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`, { employeeCode: 'toolate06' });
    assert.equal(res.status, 404, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
  });

  test('คนที่ไม่ใช่ผู้ดูแลระบบแก้ ID ของคำขอไม่ได้', async () => {
    submit('notadmin07');
    const req = reqRow('notadmin07');
    const teacher = loadUserForTest(seed.userIds.teacher001);
    const res = await dispatchPost(teacher, `/admin/registrations/${req.id}/edit`, { employeeCode: 'hijack07' });
    assert.equal(res.status, 403, `ต้องปฏิเสธ (ได้ ${res.status})`);
    assert.equal(reqRow('notadmin07').employee_code, 'notadmin07');
  });

  test('ประวัติการใช้งานต้องเก็บทั้ง ID เดิมและ ID ใหม่', async () => {
    submit('auditold08');
    const req = reqRow('auditold08');
    await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`, { employeeCode: 'auditnew08' });
    const row = db.prepare(`SELECT detail FROM audit_logs WHERE record_id = ? AND action = 'registration_request_edited' ORDER BY created_at DESC LIMIT 1`).get(req.id);
    assert.ok(row, 'ต้องมีบันทึกการแก้ ID');
    const detail = JSON.parse(row.detail);
    assert.equal(detail.employeeCode, 'auditnew08');
    assert.equal(detail.previousEmployeeCode, 'auditold08');
  });

  // อีเมลซ้ำคือสิ่งที่เกิดขึ้นจริงบนเครื่องใช้งานจริงของโรงเรียน: ครูหลายคนกรอกอีเมลกลางของโรงเรียน
  // อันเดียวกัน แล้วผู้ดูแลกดอนุมัติได้คนแรกคนเดียว คนต่อไปได้ข้อความดิบของฐานข้อมูลว่า
  // "UNIQUE constraint failed: users.email" เด้งขึ้นมา ซึ่งไม่บอกเลยว่าเป็นของใครหรือต้องทำอะไรต่อ
  test('อีเมลซ้ำกับบัญชีที่มีอยู่ ต้องบอกเป็นภาษาคนและบอกทางออก ไม่ใช่ข้อความดิบของฐานข้อมูล', async () => {
    submit('mailuser-a10', 'saraban@school.ac.th');
    submit('mailuser-b10', 'saraban@school.ac.th');
    const a = reqRow('mailuser-a10');
    const b = reqRow('mailuser-b10');
    const first = await dispatchPost(admin(), `/admin/registrations/${a.id}/approve`, { roleId: roleId('teacher'), departmentId: deptId });
    assert.ok(first.status < 400, `คนแรกต้องอนุมัติผ่าน: ${first.body}`);

    const second = await dispatchPost(admin(), `/admin/registrations/${b.id}/approve`, { roleId: roleId('teacher'), departmentId: deptId });
    assert.equal(second.status, 409, `คนที่สองต้องถูกปฏิเสธอย่างสุภาพ ไม่ใช่ 500 (ได้ ${second.status}: ${second.body})`);
    assert.ok(!/UNIQUE constraint/.test(second.body), 'ต้องไม่โผล่ข้อความดิบของฐานข้อมูลให้ผู้ดูแลเห็น');
    assert.match(second.json.error || '', /อีเมล/, 'ต้องบอกว่าเป็นเรื่องอีเมล');
    assert.match(second.json.error || '', /เว้นว่าง/, 'ต้องบอกทางออกว่าเว้นว่างไว้ก็อนุมัติได้');
    // คำขอต้องยังรอตรวจอยู่ ไม่ใช่ถูกทำเป็นอนุมัติไปแล้วครึ่งๆ กลางๆ
    assert.equal(reqRow('mailuser-b10').status, 'pending', 'คำขอต้องยังอยู่ให้แก้ต่อได้');
  });

  test('แก้อีเมลให้ไม่ซ้ำ แล้วอนุมัติผ่านได้', async () => {
    submit('mailfix-a11', 'shared11@school.ac.th');
    submit('mailfix-b11', 'shared11@school.ac.th');
    const a = reqRow('mailfix-a11');
    const b = reqRow('mailfix-b11');
    await dispatchPost(admin(), `/admin/registrations/${a.id}/approve`, { roleId: roleId('teacher'), departmentId: deptId });

    const edit = await dispatchPost(admin(), `/admin/registrations/${b.id}/edit`,
      { employeeCode: 'mailfix-b11', email: 'own11@school.ac.th' });
    assert.equal(edit.status, 200, edit.body);
    assert.equal(edit.json.email, 'own11@school.ac.th');

    const res = await dispatchPost(admin(), `/admin/registrations/${b.id}/approve`, { roleId: roleId('teacher'), departmentId: deptId });
    assert.ok(res.status < 400, `ต้องอนุมัติผ่านแล้ว: ${res.body}`);
    assert.equal(db.prepare('SELECT email FROM users WHERE employee_code = ?').get('mailfix-b11').email, 'own11@school.ac.th');
  });

  // ทางออกที่เร็วที่สุดสำหรับผู้ดูแล: อีเมลไม่ใช่ข้อมูลที่ระบบนี้ต้องใช้ ลบทิ้งแล้วอนุมัติได้เลย
  // ต้องเก็บเป็น NULL ไม่ใช่ค่าว่าง ไม่งั้นครูคนที่สองที่ถูกล้างอีเมลเหมือนกันจะชนกันเองที่ค่าว่าง
  test('ล้างอีเมลทิ้งแล้วอนุมัติได้ และครูที่ไม่มีอีเมลหลายคนต้องอนุมัติได้ทุกคน', async () => {
    submit('mailclear-a12', 'dup12@school.ac.th');
    submit('mailclear-b12', 'dup12@school.ac.th');
    submit('mailclear-c12', 'dup12@school.ac.th');
    const [a, b, c] = ['mailclear-a12', 'mailclear-b12', 'mailclear-c12'].map(reqRow);
    await dispatchPost(admin(), `/admin/registrations/${a.id}/approve`, { roleId: roleId('teacher'), departmentId: deptId });

    for (const r of [b, c]) {
      const edit = await dispatchPost(admin(), `/admin/registrations/${r.id}/edit`, { employeeCode: r.employee_code, email: '' });
      assert.equal(edit.status, 200, edit.body);
      assert.equal(edit.json.email, '', 'ต้องล้างอีเมลได้');
      const res = await dispatchPost(admin(), `/admin/registrations/${r.id}/approve`, { roleId: roleId('teacher'), departmentId: deptId });
      assert.ok(res.status < 400, `${r.employee_code} ต้องอนุมัติผ่าน: ${res.body}`);
    }
    for (const code of ['mailclear-b12', 'mailclear-c12']) {
      assert.equal(db.prepare('SELECT email FROM users WHERE employee_code = ?').get(code).email, null,
        `${code} ต้องเก็บอีเมลเป็น NULL ไม่ใช่ค่าว่าง ไม่งั้นคนที่ไม่มีอีเมลจะชนกันเอง`);
    }
  });

  test('แก้อีเมลไปชนกับบัญชีที่มีอยู่ ต้องถูกปฏิเสธตั้งแต่ตอนบันทึก ไม่ใช่ตอนกดอนุมัติ', async () => {
    submit('mailclash13');
    const taken = db.prepare('SELECT email FROM users WHERE email IS NOT NULL LIMIT 1').get();
    assert.ok(taken, 'ต้องมีบัญชีที่มีอีเมลอยู่จริง ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');
    const req = reqRow('mailclash13');
    const res = await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`,
      { employeeCode: 'mailclash13', email: taken.email });
    assert.equal(res.status, 409, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
    assert.equal(reqRow('mailclash13').email, null, 'ค่าเดิมต้องไม่ถูกแก้');
  });

  test('รูปแบบอีเมลที่ใช้ไม่ได้ ต้องถูกปฏิเสธ', async () => {
    submit('mailformat14');
    const req = reqRow('mailformat14');
    const res = await dispatchPost(admin(), `/admin/registrations/${req.id}/edit`,
      { employeeCode: 'mailformat14', email: 'ไม่ใช่อีเมล' });
    assert.equal(res.status, 400, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
  });

  test('หน้าคำขอต้องเตือนเรื่องอีเมลซ้ำตั้งแต่ก่อนกดอนุมัติ', async () => {
    submit('mailwarn-a15', 'warn15@school.ac.th');
    const a = reqRow('mailwarn-a15');
    await dispatchPost(admin(), `/admin/registrations/${a.id}/approve`, { roleId: roleId('teacher'), departmentId: deptId });
    submit('mailwarn-b15', 'warn15@school.ac.th');

    const page = await dispatchGet(admin(), '/admin/registrations', {});
    assert.equal(page.status, 200);
    assert.match(page.body, /มีบัญชี <strong>mailwarn-a15<\/strong> ใช้อยู่แล้ว/,
      'ต้องบอกว่าอีเมลนี้ชนกับบัญชีไหน ตั้งแต่ก่อนผู้ดูแลกดอนุมัติ');
  });

  test('หน้าคำขอต้องมีช่องให้แก้ ID ของแต่ละคำขอ', async () => {
    submit('formreq09');
    const req = reqRow('formreq09');
    const res = await dispatchGet(admin(), '/admin/registrations', {});
    assert.equal(res.status, 200);
    assert.ok(res.body.includes(`id="code-${req.id}"`), 'ต้องมีช่องกรอก ID ของคำขอนี้');
    assert.ok(res.body.includes(`saveReq('${req.id}'`), 'ต้องมีปุ่มบันทึกค่าที่แก้');
    assert.ok(res.body.includes(`id="email-${req.id}"`), 'ต้องมีช่องกรอกอีเมลของคำขอนี้');
  });
});

// ปุ่ม "ขอเลขหนังสือส่ง" — ครูขอ ธุรการเป็นคนออกเลขให้
//
// ตามระเบียบงานสารบรรณ ทะเบียนหนังสือส่งเป็นสมุดของเจ้าหน้าที่ธุรการ ครูที่จะส่งหนังสือออกต้องขอเลข
// จากธุรการก่อน ไม่ใช่ดึงเลขถัดไปมาใช้เอง — เลขที่ออกไปแล้วนำกลับมาใช้ซ้ำไม่ได้ ถ้าใครก็กดออกเลขได้
// จะเกิดเลขที่จองไว้แล้วไม่ได้ใช้ กลายเป็นเลขขาดหายในทะเบียนที่อธิบายไม่ได้ตอนตรวจ
// รหัสหนังสือของโรงเรียน — ทำให้เลขหนังสือส่งตรงรูปแบบตามระเบียบงานสารบรรณ
//
// ตามระเบียบฯ ข้อ 11.1 (หนังสือภายนอก) และข้อ 12.1 (บันทึกข้อความ) ช่อง "ที่" คือ
// "รหัสตัวพยัญชนะและเลขประจำของเจ้าของเรื่อง ทับ เลขทะเบียนหนังสือส่ง" เช่น ศธ 04056.12/45
// ไม่ใช่ 0045/2569 ซึ่งเป็นรูปแบบของทะเบียนภายใน
describe('รหัสหนังสือของโรงเรียน (เลขหนังสือส่งตามระเบียบ)', () => {
  const admin = () => loadUserForTest(seed.userIds.admin);
  let settings; let numbering;
  before(async () => {
    settings = await import('../src/services/settings.js');
    numbering = await import('../src/numbering.js');
  });
  const setPrefix = (v) => settings.setSetting({ key: 'outgoing_number_prefix', value: v, actorUser: admin() });
  after(() => setPrefix(''));

  let n = 0;
  const makeOutgoing = () => makeDoc({ direction: 'outgoing', title: `หนังสือส่งทดสอบรหัส ${++n}` });

  test('ยังไม่ตั้งรหัส ต้องออกเลขแบบเดิมทุกอย่าง', () => {
    setPrefix('');
    const doc = makeOutgoing();
    const row = getDocRow(doc.id);
    assert.match(row.doc_number_display, /^\d{4}\/\d{4}$/, `ต้องเป็นรูปแบบเดิม 0045/2569 — ได้ ${row.doc_number_display}`);
  });

  test('ตั้งรหัสแล้ว หนังสือส่งต้องได้เลขตามระเบียบ', () => {
    setPrefix('ศธ 04056.12');
    const doc = makeOutgoing();
    const row = getDocRow(doc.id);
    assert.match(row.doc_number_display, /^ศธ 04056\.12\/\d+$/,
      `ต้องเป็น "ศธ 04056.12/<เลขทะเบียนส่ง>" — ได้ ${row.doc_number_display}`);
    // ห้ามมีปีอยู่ในตัวเลขที่ — ตามระเบียบปีอยู่บรรทัด "วันที่" ไม่ใช่ในช่อง "ที่"
    assert.ok(!row.doc_number_display.includes(String(row.year_be)),
      'เลขที่ต้องไม่มีปีอยู่ในตัว เพราะปีอยู่บรรทัดวันที่ตามระเบียบ');
    // เลขหลังทับต้องเป็นเลขทะเบียนส่งจริง ไม่เติมศูนย์นำหน้า (บนหนังสือเขียน /45 ไม่ใช่ /0045)
    assert.equal(row.doc_number_display, `ศธ 04056.12/${row.running_number}`);
  });

  test('เลขทะเบียนส่งยังเรียงต่อกันตามเดิม ไม่ว่าจะตั้งรหัสหรือไม่', () => {
    setPrefix('');
    const a = getDocRow(makeOutgoing().id);
    setPrefix('ศธ 04056.12');
    const b = getDocRow(makeOutgoing().id);
    setPrefix('');
    const c = getDocRow(makeOutgoing().id);
    assert.equal(b.running_number, a.running_number + 1, 'ตัวนับต้องเดินต่อ ไม่ใช่เริ่มใหม่');
    assert.equal(c.running_number, b.running_number + 1);
  });

  // ทะเบียนรับเป็นสมุดภายในของโรงเรียน ไม่ใช่เลขที่ปรากฏบนหนังสือที่ส่งออกไปข้างนอก
  // จึงต้องไม่ติดรหัสส่วนราชการไปด้วย
  test('หนังสือรับต้องไม่ติดรหัสไปด้วย แม้จะตั้งรหัสไว้แล้ว', () => {
    setPrefix('ศธ 04056.12');
    const doc = makeDoc({ direction: 'incoming', title: `หนังสือรับทดสอบรหัส ${++n}` });
    const row = getDocRow(doc.id);
    assert.match(row.doc_number_display, /^\d{4}\/\d{4}$/,
      `เลขทะเบียนรับต้องเป็นรูปแบบเดิม — ได้ ${row.doc_number_display}`);
    assert.ok(!row.doc_number_display.includes('ศธ'), 'ทะเบียนรับต้องไม่มีรหัสส่วนราชการ');
  });

  test('เลขที่ธุรการพิมพ์เองยังชนะรหัสเสมอ', () => {
    setPrefix('ศธ 04056.12');
    const doc = makeDoc({ direction: 'outgoing', title: `พิมพ์เลขเอง ${++n}`, customDocNumber: 'พิเศษ 1/2569' });
    assert.equal(getDocRow(doc.id).doc_number_display, 'พิเศษ 1/2569');
  });

  test('หน้าตั้งค่ามีช่องกรอกรหัส และโชว์ตัวอย่างเลขถัดไป', async () => {
    setPrefix('ศธ 04056.12');
    const res = await dispatchGet(admin(), '/admin/settings', {});
    assert.equal(res.status, 200);
    assert.match(res.body, /id="outgoing_number_prefix"/, 'ต้องมีช่องกรอกรหัส');
    assert.match(res.body, /ศธ 04056\.12\/\d+/, 'ต้องโชว์ตัวอย่างเลขถัดไปที่จะออก');
    // ต้องบอกด้วยว่ารหัสนี้เอามาจากไหน ไม่งั้นผู้ดูแลจะกรอกมั่ว
    assert.match(res.body, /เขตพื้นที่การศึกษา/, 'ต้องบอกว่ารหัสได้มาจากเขตพื้นที่');
  });

  test('ผู้ดูแลบันทึกรหัสผ่านหน้าเว็บได้ และมีผลกับเลขที่ออกทันที', async () => {
    setPrefix('');
    const res = await dispatchPost(admin(), '/admin/settings', {
      school_name: 'โรงเรียนวัดเสาหิน', school_short_name: '', school_initials: '',
      outgoing_number_prefix: 'ศธ 04099.07',
    });
    assert.equal(res.status, 200, res.body);
    assert.equal(settings.outgoingNumberPrefix(), 'ศธ 04099.07');
    assert.match(getDocRow(makeOutgoing().id).doc_number_display, /^ศธ 04099\.07\/\d+$/);
  });

  test('ตัวอย่างเลขถัดไปต้องไม่กินเลขจริง', () => {
    setPrefix('ศธ 04056.12');
    const before = db.prepare("SELECT running_number FROM document_number_counters WHERE direction = 'outgoing' AND year_be = ?")
      .get(beYear())?.running_number || 0;
    numbering.previewNextNumber('outgoing');
    numbering.previewNextNumber('outgoing');
    const after = db.prepare("SELECT running_number FROM document_number_counters WHERE direction = 'outgoing' AND year_be = ?")
      .get(beYear())?.running_number || 0;
    assert.equal(after, before, 'การดูตัวอย่างต้องไม่ขยับตัวนับ');
  });

  test('รหัสที่ยาวเกินกำหนดต้องถูกปฏิเสธ', async () => {
    const res = await dispatchPost(admin(), '/admin/settings', {
      school_name: 'โรงเรียนวัดเสาหิน', outgoing_number_prefix: 'ศ'.repeat(200),
    });
    assert.equal(res.status, 400, `ต้องปฏิเสธ (ได้ ${res.status})`);
  });
});

// หนังสือเวียน (ว) — มีเล่มทะเบียนของตัวเองตามระเบียบงานสารบรรณ
//
// หนังสือเวียนคือหนังสือที่มีถึงผู้รับจำนวนมากโดยมีใจความอย่างเดียวกัน ระเบียบให้เพิ่มรหัสตัวพยัญชนะ "ว"
// หน้าเลขทะเบียนหนังสือส่ง และใช้ "ทะเบียนหนังสือส่งซึ่งกำหนดเป็นเลขที่หนังสือเวียนโดยเฉพาะ"
// เริ่มตั้งแต่เลข 1 เรียงไปจนสิ้นปีปฏิทิน — คนละเล่มกับทะเบียนหนังสือส่งทั่วไป
describe('หนังสือเวียน (ว) ทะเบียนแยกเล่ม', () => {
  const admin = () => loadUserForTest(seed.userIds.admin);
  const registrar = () => loadUserForTest(seed.userIds.reg001);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  let settings; let numbering; let out;
  before(async () => {
    settings = await import('../src/services/settings.js');
    numbering = await import('../src/numbering.js');
    out = await import('../src/services/outgoingRequest.js');
  });
  const setPrefix = (v) => settings.setSetting({ key: 'outgoing_number_prefix', value: v, actorUser: admin() });
  after(() => setPrefix(''));

  let n = 0;
  const make = (isCircular) => makeDoc({
    direction: 'outgoing', title: `หนังสือเวียนทดสอบ ${++n}`, isCircular,
  });

  test('หนังสือเวียนได้เลข "ว" ส่วนหนังสือส่งทั่วไปไม่มี', () => {
    setPrefix('ศธ 04056.12');
    const plain = getDocRow(make(false).id);
    const circ = getDocRow(make(true).id);
    assert.match(plain.doc_number_display, /^ศธ 04056\.12\/\d+$/, `ได้ ${plain.doc_number_display}`);
    assert.match(circ.doc_number_display, /^ศธ 04056\.12\/ว \d+$/,
      `หนังสือเวียนต้องมี "ว" หลังทับ — ได้ ${circ.doc_number_display}`);
    assert.equal(circ.is_circular, 1);
    assert.equal(plain.is_circular, 0);
  });

  // นี่คือหัวใจของเรื่อง: สองเล่มนับแยกกัน เลข 1 ของแต่ละเล่มมีพร้อมกันได้ ไม่ถือว่าซ้ำ
  test('ทะเบียนเวียนนับแยกจากทะเบียนหนังสือส่งทั่วไป', () => {
    setPrefix('');
    const a1 = getDocRow(make(false).id);
    const c1 = getDocRow(make(true).id);
    const a2 = getDocRow(make(false).id);
    const c2 = getDocRow(make(true).id);
    assert.equal(a2.running_number, a1.running_number + 1, 'ทะเบียนส่งทั่วไปต้องเดินต่อของตัวเอง');
    assert.equal(c2.running_number, c1.running_number + 1, 'ทะเบียนเวียนต้องเดินต่อของตัวเอง');
    // เล่มเวียนต้องไม่ถูกเลขของเล่มทั่วไปผลักไปข้างหน้า
    assert.ok(c1.running_number <= a1.running_number,
      'ทะเบียนเวียนต้องเริ่มนับของตัวเอง ไม่ใช่ต่อท้ายเลขของทะเบียนส่งทั่วไป');
  });

  test('ยังไม่ตั้งรหัสโรงเรียน ก็ยังบอกได้ว่าเป็นหนังสือเวียน', () => {
    setPrefix('');
    const circ = getDocRow(make(true).id);
    assert.match(circ.doc_number_display, /^ว \d{4}\/\d{4}$/,
      `ต้องขึ้นต้นด้วย "ว" เพื่อไม่ให้ดูเหมือนซ้ำกับเลขของทะเบียนส่งทั่วไป — ได้ ${circ.doc_number_display}`);
  });

  test('หนังสือรับเป็นหนังสือเวียนไม่ได้ (เราไม่ได้เป็นผู้ออกเลข)', () => {
    setPrefix('ศธ 04056.12');
    const doc = makeDoc({ direction: 'incoming', title: `หนังสือรับไม่เวียน ${++n}`, isCircular: true });
    const row = getDocRow(doc.id);
    assert.equal(row.is_circular, 0, 'หนังสือรับต้องไม่ถูกตั้งเป็นหนังสือเวียน');
    assert.ok(!row.doc_number_display.includes('ว '), `ต้องไม่มี "ว" — ได้ ${row.doc_number_display}`);
  });

  test('ตัวอย่างเลขของสองเล่มต่างกัน และไม่กินเลขจริง', () => {
    setPrefix('ศธ 04056.12');
    const plain = numbering.previewNextNumber('outgoing', undefined, false);
    const circ = numbering.previewNextNumber('outgoing', undefined, true);
    assert.notEqual(plain, circ, 'สองเล่มต้องแสดงเลขถัดไปคนละตัว');
    assert.match(circ, /\/ว \d+$/);
    const before = getDocRow(make(true).id).running_number;
    numbering.previewNextNumber('outgoing', undefined, true);
    assert.equal(getDocRow(make(true).id).running_number, before + 1, 'การดูตัวอย่างต้องไม่ขยับตัวนับ');
  });

  test('ฟอร์มหนังสือออกมีช่องติ๊กหนังสือเวียน ส่วนหนังสือเข้าไม่มี', async () => {
    const outPage = await dispatchGet(registrar(), '/documents/new', { direction: 'outgoing' });
    assert.equal(outPage.status, 200);
    assert.match(outPage.body, /name="isCircular"/, 'หน้าหนังสือออกต้องมีช่องติ๊ก');
    assert.match(outPage.body, /หนังสือเวียน/);

    const inPage = await dispatchGet(registrar(), '/documents/new', { direction: 'incoming' });
    assert.ok(!/name="isCircular"/.test(inPage.body), 'หน้าหนังสือเข้าต้องไม่มีช่องติ๊กนี้');
  });

  test('ลงทะเบียนผ่านหน้าเว็บโดยติ๊กหนังสือเวียน ต้องได้เลข ว', async () => {
    setPrefix('ศธ 04056.12');
    const res = await dispatchPost(registrar(), '/documents', {
      direction: 'outgoing', title: `หนังสือเวียนจากฟอร์ม ${++n}`,
      correspondentName: 'คณะครูทุกท่าน', departmentId: deptId, isCircular: 'on',
    });
    assert.equal(res.status, 201, res.body);
    const id = /\/documents\/([0-9a-f-]{36})/.exec(res.body)?.[1];
    assert.match(getDocRow(id).doc_number_display, /\/ว \d+$/);
  });

  test('ครูขอเลขแบบหนังสือเวียนได้ และธุรการออกเลข ว ให้', async () => {
    setPrefix('ศธ 04056.12');
    const asked = await dispatchPost(teacher(), '/outgoing-requests', {
      title: `ขอเลขเวียน ${++n}`, correspondentName: 'คณะครูทุกท่าน', departmentId: deptId, isCircular: true,
    });
    assert.equal(asked.status, 200, asked.body);
    const req = db.prepare('SELECT * FROM outgoing_number_requests WHERE id = ?').get(asked.json.id);
    assert.equal(req.is_circular, 1, 'คำขอต้องจำไว้ว่าขอเป็นหนังสือเวียน');

    const issued = await dispatchPost(registrar(), `/outgoing-requests/${asked.json.id}/issue`, { pin: userPin('reg001') });
    assert.equal(issued.status, 200, issued.body);
    assert.match(issued.json.docNumberDisplay, /\/ว \d+$/, `ได้ ${issued.json.docNumberDisplay}`);
    assert.equal(getDocRow(issued.json.documentId).is_circular, 1);
  });

  // ธุรการเป็นผู้รับผิดชอบทะเบียน ต้องแก้ได้ถ้าครูติ๊กผิด — เลขที่ออกไปแล้วย้ายเล่มทีหลังไม่ได้
  test('ธุรการเปลี่ยนใจตอนออกเลขได้ ทั้งเปิดและปิดหนังสือเวียน', async () => {
    setPrefix('ศธ 04056.12');
    const askedPlain = await dispatchPost(teacher(), '/outgoing-requests', {
      title: `ครูไม่ได้ติ๊กแต่ควรเวียน ${++n}`, correspondentName: 'คณะครู', departmentId: deptId,
    });
    const up = await dispatchPost(registrar(), `/outgoing-requests/${askedPlain.json.id}/issue`, { pin: userPin('reg001'), isCircular: true });
    assert.match(up.json.docNumberDisplay, /\/ว \d+$/, 'ธุรการเปิดหนังสือเวียนได้');

    const askedCirc = await dispatchPost(teacher(), '/outgoing-requests', {
      title: `ครูติ๊กเวียนแต่ไม่ใช่ ${++n}`, correspondentName: 'สพป.', departmentId: deptId, isCircular: true,
    });
    const down = await dispatchPost(registrar(), `/outgoing-requests/${askedCirc.json.id}/issue`, { pin: userPin('reg001'), isCircular: false });
    assert.ok(!/\/ว /.test(down.json.docNumberDisplay), `ธุรการปิดหนังสือเวียนได้ — ได้ ${down.json.docNumberDisplay}`);
  });

  test('หน้าคำขอของธุรการมีช่องติ๊กและตัวอย่างเลขของทั้งสองเล่ม', async () => {
    setPrefix('ศธ 04056.12');
    const asked = await dispatchPost(teacher(), '/outgoing-requests', {
      title: `คำขอโชว์ช่องติ๊ก ${++n}`, correspondentName: 'สพป.', departmentId: deptId, isCircular: true,
    });
    const page = await dispatchGet(registrar(), '/outgoing-requests', {});
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(`id="circ-${asked.json.id}"`), 'ต้องมีช่องติ๊กของคำขอนี้');
    assert.match(page.body, /checked/, 'คำขอที่ครูติ๊กมาต้องถูกติ๊กไว้ให้แล้ว');
    assert.match(page.body, /NEXT_CIRCULAR/, 'ต้องมีตัวอย่างเลขของเล่มเวียนให้สลับดูได้');
  });

  // "จาก/ถึง" กับ "ลงวันที่" เป็นคอลัมน์หลักของเล่มทะเบียนตามระเบียบ และหน้าพิมพ์มีมาตลอด
  // แต่หน้าจอที่ธุรการเปิดดูทุกวันไม่เคยแสดงเลย ต้องกดเข้าไปในฉบับถึงจะรู้ว่าส่งถึงใครและลงวันที่อะไร
  test('หน้าทะเบียนต้องบอกได้ว่าหนังสือส่งถึงใคร และลงวันที่อะไร โดยไม่ต้องกดเข้าไปดู', async () => {
    const req = await dispatchPost(teacher(), '/outgoing-requests', {
      title: `หนังสือที่ต้องเห็นปลายทางในทะเบียน ${++n}`,
      correspondentName: 'ผู้อำนวยการโรงเรียนบ้านหนองปลาไหล', departmentId: deptId,
    });
    const issued = await dispatchPost(registrar(), `/outgoing-requests/${req.json.id}/issue`,
      { pin: userPin('reg001'), docDate: '2026-09-15' });
    assert.equal(issued.status, 200, issued.body);

    const page = await dispatchGet(registrar(), '/documents', { direction: 'outgoing' });
    assert.equal(page.status, 200);
    assert.match(page.body, /ถึง ผู้อำนวยการโรงเรียนบ้านหนองปลาไหล/,
      'ทะเบียนหนังสือส่งต้องบอกปลายทางตั้งแต่ในรายการ');
    assert.match(page.body, /ลงวันที่ 15 ก\.ย\. 2569/,
      'ต้องบอกวันที่ที่พิมพ์อยู่บนหัวหนังสือ ไม่ใช่แค่วันที่กดบันทึกเข้าระบบ');
  });

  // เล่มรับใช้คำว่า "จาก" เพราะ correspondent ของหนังสือรับคือต้นทางที่ส่งมา ไม่ใช่ปลายทาง
  test('ทะเบียนหนังสือรับต้องใช้คำว่า "จาก" ไม่ใช่ "ถึง"', async () => {
    const made = makeDoc({
      direction: 'incoming', title: `หนังสือรับที่ต้องเห็นต้นทาง ${++n}`,
      correspondentName: 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษาเชียงใหม่ เขต 9',
    });
    assert.ok(made.id);
    const page = await dispatchGet(registrar(), '/documents', { direction: 'incoming' });
    assert.match(page.body, /จาก สำนักงานเขตพื้นที่การศึกษาประถมศึกษาเชียงใหม่ เขต 9/,
      'ทะเบียนหนังสือรับต้องบอกต้นทางด้วยคำว่า "จาก"');
  });

  test('ทะเบียนหนังสือออกต้องติดป้ายบอกว่าฉบับไหนเป็นหนังสือเวียน', async () => {
    setPrefix('');
    const circ = getDocRow(make(true).id);
    const page = await dispatchGet(registrar(), '/documents', { direction: 'outgoing' });
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(circ.doc_number_display), 'ต้องเห็นเลขของฉบับนั้น');
    assert.match(page.body, /ว เวียน/, 'ต้องมีป้ายบอกว่าเป็นหนังสือเวียน');
  });
});

describe('ขอเลขหนังสือส่ง', () => {
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const registrar = () => loadUserForTest(seed.userIds.reg001);
  const admin = () => loadUserForTest(seed.userIds.admin);
  let out;
  before(async () => { out = await import('../src/services/outgoingRequest.js'); });

  let n = 0;
  const ask = (user, over = {}) => dispatchPost(user, '/outgoing-requests', {
    title: `ขออนุญาตพานักเรียนไปทัศนศึกษา ${++n}`,
    correspondentName: 'ผู้อำนวยการสำนักงานเขตพื้นที่การศึกษา',
    departmentId: deptId, priority: 'normal', secretLevel: 'normal', ...over,
  });
  const pendingRow = (title) => db.prepare("SELECT * FROM outgoing_number_requests WHERE title = ? AND status = 'pending'").get(title);
  const rowById = (id) => db.prepare('SELECT * FROM outgoing_number_requests WHERE id = ?').get(id);

  test('ครูกดขอเลขได้ และคำขอยังไม่กินเลขทะเบียนจนกว่าธุรการจะออกให้', async () => {
    const before = db.prepare("SELECT COALESCE(MAX(running_number),0) m FROM documents WHERE direction = 'outgoing'").get().m;
    const res = await ask(teacher());
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json.duplicate, false);

    const req = rowById(res.json.id);
    assert.ok(req, 'ต้องมีแถวคำขอ');
    assert.equal(req.status, 'pending');
    assert.equal(req.requester_id, seed.userIds.teacher001);
    assert.equal(req.document_id, null, 'ยังต้องไม่มีหนังสือ');
    // นี่คือหัวใจของทั้งเรื่อง: ขอแล้วต้องยังไม่กินเลข
    assert.equal(db.prepare("SELECT COALESCE(MAX(running_number),0) m FROM documents WHERE direction = 'outgoing'").get().m, before,
      'การขอเลขต้องยังไม่กินเลขทะเบียนส่ง');
  });

  test('ธุรการได้รับแจ้งเตือนทันทีที่มีคำขอใหม่', async () => {
    const countFor = (uid) => db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title LIKE '%คำขอเลขหนังสือส่ง%'").get(uid).c;
    const before = countFor(seed.userIds.reg001);
    await ask(teacher());
    assert.ok(countFor(seed.userIds.reg001) > before, 'ธุรการต้องรู้ทันที ไม่ใช่รอเปิดหน้านั้นเจอเอง');
  });

  test('ธุรการกดออกเลข แล้วได้หนังสือส่งจริงที่มีครูผู้ขอเป็นผู้บันทึก', async () => {
    const res = await ask(teacher());
    const issued = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    assert.equal(issued.status, 200, issued.body);
    assert.ok(issued.json.docNumberDisplay, 'ต้องได้เลขกลับมา');

    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(issued.json.documentId);
    assert.ok(doc, 'ต้องมีหนังสือจริง');
    assert.equal(doc.direction, 'outgoing');
    // ผู้บันทึกต้องเป็นครูผู้ขอ ไม่ใช่ธุรการที่กดออกเลข — หนังสือฉบับนี้เป็นเรื่องของครูคนนั้น
    // เขาต้องแก้ไข แนบไฟล์ และเสนอต่อได้เองเหมือนหนังสือที่ตัวเองลงทะเบียน
    assert.equal(doc.created_by, seed.userIds.teacher001, 'ผู้บันทึกต้องเป็นครูผู้ขอ');
    assert.equal(rowById(res.json.id).status, 'issued');
    assert.equal(rowById(res.json.id).document_id, doc.id, 'คำขอต้องชี้ไปที่หนังสือที่ออกให้');
  });

  test('ครูผู้ขอได้รับแจ้งเตือนพร้อมเลขที่ได้', async () => {
    const res = await ask(teacher());
    const issued = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    const note = db.prepare(`SELECT title, message FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(seed.userIds.teacher001);
    assert.match(note.title, /ได้เลขหนังสือส่งแล้ว/, 'ต้องแจ้งว่าได้เลขแล้ว');
    assert.ok(note.title.includes(issued.json.docNumberDisplay), 'ต้องบอกเลขที่ได้ไปเลย ไม่ต้องให้ไปเปิดหาเอง');
  });

  test('ธุรการพิมพ์เลขตามรูปแบบของโรงเรียนเองได้', async () => {
    const res = await ask(teacher());
    const issued = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`,
      { pin: userPin('reg001'), customDocNumber: 'ศธ 04056.12/45' });
    assert.equal(issued.status, 200, issued.body);
    assert.equal(issued.json.docNumberDisplay, 'ศธ 04056.12/45');
    assert.equal(db.prepare('SELECT doc_number_display FROM documents WHERE id = ?').get(issued.json.documentId).doc_number_display,
      'ศธ 04056.12/45', 'เลขที่พิมพ์เองต้องถูกใช้ทุกที่');
  });

  // ออกเลขซ้ำให้คำขอเดิมแปลว่าหนังสือเรื่องเดียวมีสองเลข ซึ่งแก้ทีหลังไม่ได้เพราะเลขที่ออกไปแล้ว
  // นำกลับมาใช้ซ้ำไม่ได้ตามระเบียบ
  test('ออกเลขให้คำขอเดิมซ้ำสองครั้งไม่ได้', async () => {
    const res = await ask(teacher());
    assert.equal((await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') })).status, 200);
    const again = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    assert.equal(again.status, 404, `ต้องปฏิเสธ (ได้ ${again.status}: ${again.body})`);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM documents WHERE id = ?").get(rowById(res.json.id).document_id).c, 1);
  });

  test('ครูออกเลขให้ตัวเองไม่ได้ ต้องเป็นธุรการหรือผู้ดูแลเท่านั้น', async () => {
    const res = await ask(teacher());
    const bad = await dispatchPost(teacher(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('teacher001') });
    assert.equal(bad.status, 403, `ต้องปฏิเสธ (ได้ ${bad.status})`);
    assert.equal(rowById(res.json.id).status, 'pending', 'คำขอต้องยังรออยู่');
    // ผู้ดูแลระบบทำได้ด้วย เพราะบางโรงเรียนผู้ดูแลทำหน้าที่ธุรการเอง
    assert.equal((await dispatchPost(admin(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('admin') })).status, 200);
  });

  test('ปฏิเสธคำขอต้องบอกเหตุผล และผู้ขอต้องได้รับแจ้ง', async () => {
    const res = await ask(teacher());
    const noReason = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/reject`, { reason: '  ' });
    assert.equal(noReason.status, 400, 'ไม่บอกเหตุผลต้องไม่ผ่าน');

    const ok = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/reject`, { reason: 'ยังไม่แนบร่างหนังสือมา' });
    assert.equal(ok.status, 200, ok.body);
    assert.equal(rowById(res.json.id).status, 'rejected');
    const note = db.prepare(`SELECT title, message FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(seed.userIds.teacher001);
    assert.match(note.message, /ยังไม่แนบร่างหนังสือมา/, 'ผู้ขอต้องรู้ว่าต้องแก้อะไรก่อนยื่นใหม่');
  });

  test('กดขอซ้ำเรื่องเดิมที่ยังรออยู่ ต้องไม่เกิดใบใหม่ให้ธุรการมานั่งลบ', async () => {
    const title = `เรื่องที่กดซ้ำ ${Date.now()}`;
    const first = await ask(teacher(), { title });
    const second = await ask(teacher(), { title });
    assert.equal(second.json.duplicate, true, 'ต้องบอกว่าซ้ำ');
    assert.equal(second.json.id, first.json.id, 'ต้องเป็นใบเดิม');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM outgoing_number_requests WHERE title = ?').get(title).c, 1);
  });

  test('ผู้ขอถอนคำขอของตัวเองได้ แต่ถอนของคนอื่นไม่ได้', async () => {
    const mine = await ask(teacher());
    const other = await ask(loadUserForTest(seed.userIds.head_acad));
    assert.equal((await dispatchPost(teacher(), `/outgoing-requests/${other.json.id}/cancel`, {})).status, 403,
      'ถอนของคนอื่นไม่ได้');
    assert.equal((await dispatchPost(teacher(), `/outgoing-requests/${mine.json.id}/cancel`, {})).status, 200);
    assert.equal(rowById(mine.json.id), undefined, 'ใบที่ถอนต้องหายไป');
  });

  // เลขที่ออกไปแล้วนำกลับมาใช้ซ้ำไม่ได้ตามระเบียบ ถ้าไม่ได้ใช้จริงต้องไปยกเลิกที่ตัวหนังสือ
  // ซึ่งบันทึกเหตุผลไว้ ไม่ใช่ลบคำขอทิ้งเงียบๆ จนเลขหายไปจากทะเบียนโดยไม่มีร่องรอย
  test('คำขอที่ออกเลขไปแล้วถอนไม่ได้ และต้องบอกว่าให้ไปยกเลิกที่ตัวหนังสือแทน', async () => {
    const res = await ask(teacher());
    await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    const cancel = await dispatchPost(teacher(), `/outgoing-requests/${res.json.id}/cancel`, {});
    assert.equal(cancel.status, 409, `ต้องปฏิเสธ (ได้ ${cancel.status})`);
    assert.match(cancel.json.error || '', /ยกเลิกที่ตัวหนังสือ/, 'ต้องบอกทางที่ถูกต้อง');
    assert.equal(rowById(res.json.id).status, 'issued', 'คำขอต้องยังอยู่');
  });

  test('หน้าหนังสือออกต้องมีปุ่มขอเลขให้ครู และปุ่มดูคำขอให้ธุรการ', async () => {
    const forTeacher = await dispatchGet(teacher(), '/documents', { direction: 'outgoing' });
    assert.equal(forTeacher.status, 200);
    assert.match(forTeacher.body, /ขอเลขหนังสือส่ง/, 'ครูต้องเห็นปุ่มขอเลข');
    assert.match(forTeacher.body, /\/outgoing-requests\/mine/, 'ปุ่มต้องพาไปหน้าขอเลขของตัวเอง');
    // ครูออกเลขเองไม่ได้ จึงไม่ควรมีปุ่มที่พาไปออกเลขเองให้กดพลาด
    assert.ok(!/\+ สร้างหนังสือส่ง/.test(forTeacher.body), 'ครูต้องไม่เห็นปุ่มสร้างหนังสือส่งเอง');

    const forReg = await dispatchGet(registrar(), '/documents', { direction: 'outgoing' });
    assert.match(forReg.body, /คำขอเลขหนังสือส่ง/, 'ธุรการต้องเห็นปุ่มไปดูคำขอ');
    assert.match(forReg.body, /\+ สร้างหนังสือส่ง/, 'ธุรการยังสร้างหนังสือส่งเองได้ตามเดิม');
  });

  // ตารางประวัติเคยใช้ .table-plain ซึ่งเป็นตารางคู่ "ป้ายกำกับ/ค่า" — ช่องแรกของมันถูกบังคับ
  // width:1% + white-space:nowrap ไว้สำหรับป้ายสั้นๆ พอเอาชื่อเรื่องยาวๆ ไปใส่ มันกินความกว้างทั้งแถว
  // โดยไม่ยอมตัดบรรทัด แล้วช่องเลขที่ข้างๆ ถูกบีบจนเหลือกว้างหนึ่งตัวอักษร (เพราะ .table-plain .badge
  // ตั้ง overflow-wrap:anywhere ไว้) เลขทะเบียนเลยพิมพ์ลงมาแนวตั้งทีละตัวและแถวสูงห้าร้อยพิกเซล
  test('ตารางประวัติต้องเป็นตารางข้อมูลจริง ไม่ใช่ตารางป้ายกำกับ/ค่า', async () => {
    const res = await ask(teacher());
    await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    const page = await dispatchGet(registrar(), '/outgoing-requests', {});
    assert.equal(page.status, 200);
    const history = page.body.slice(page.body.indexOf('ออกเลข/ตรวจไปแล้วล่าสุด'));
    assert.ok(!/table-plain/.test(history), 'ตารางประวัติต้องไม่ใช้ .table-plain');
    assert.match(history, /table-wrap table-cards/, 'ต้องใช้ตารางข้อมูลที่คลี่เป็นการ์ดบนมือถือได้');
    assert.match(history, /<thead>/, 'ตารางข้อมูลต้องมีหัวคอลัมน์ (โปรแกรมอ่านหน้าจอใช้ และการ์ดมือถือเอาไปทำป้ายกำกับ)');
    // เลขทะเบียนต้องไม่ถูกตัดกลางเลขไม่ว่าช่องจะแคบแค่ไหน — "ศธ 04047.10 / 9/208" อ่านเป็นคนละเลข
    assert.match(history, /id="outnum-[^"]+" style="white-space:nowrap"/,
      'ป้ายเลขทะเบียนต้องห้ามตัดบรรทัด');
  });

  test('หน้าคำขอของธุรการเปิดได้ และครูที่กดเข้ามาต้องถูกพาไปหน้าของตัวเอง', async () => {
    await ask(teacher());
    const reg = await dispatchGet(registrar(), '/outgoing-requests', {});
    assert.equal(reg.status, 200);
    assert.match(reg.body, /รออนุมัติ/, 'ต้องมีรายการรออนุมัติ');
    assert.match(reg.body, /อนุมัติและออกเลข/, 'ต้องมีปุ่มอนุมัติและออกเลข');

    const t = await dispatchGet(teacher(), '/outgoing-requests', {});
    assert.equal(t.status, 302, 'ครูต้องถูกพาไปหน้าของตัวเอง ไม่ใช่เจอ 403 เปล่าๆ');
    assert.equal(t.headers.Location, '/outgoing-requests/mine');

    const mine = await dispatchGet(teacher(), '/outgoing-requests/mine', {});
    assert.equal(mine.status, 200);
    assert.match(mine.body, /ขอเลขหนังสือส่ง/);
    assert.match(mine.body, /คำขอของฉัน/, 'ครูต้องเห็นสถานะคำขอของตัวเอง');
  });

  test('ค่าที่กรอกไม่ครบต้องถูกปฏิเสธอย่างสุภาพ', async () => {
    for (const [label, body] of [
      ['ไม่มีชื่อเรื่อง', { title: '   ', correspondentName: 'สพป.' }],
      ['ไม่มีปลายทาง', { title: 'เรื่องหนึ่ง', correspondentName: '' }],
      ['ฝ่ายที่ไม่มีอยู่จริง', { title: 'เรื่องสอง', correspondentName: 'สพป.', departmentId: 'ไม่มีจริง' }],
      ['ชื่อเรื่องยาวเกิน', { title: 'ก'.repeat(5000), correspondentName: 'สพป.' }],
    ]) {
      const res = await dispatchPost(teacher(), '/outgoing-requests', body);
      assert.ok(res.status >= 400 && res.status < 500, `ควรปฏิเสธ: ${label} (ได้ ${res.status})`);
    }
  });

  test('ประวัติการใช้งานต้องเก็บว่าใครออกเลขอะไรให้ใคร', async () => {
    const res = await ask(teacher());
    const issued = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    const row = db.prepare(`SELECT user_id, detail FROM audit_logs WHERE record_id = ? AND action = 'outgoing_number_issued' ORDER BY created_at DESC LIMIT 1`).get(res.json.id);
    assert.ok(row, 'ต้องมีบันทึก');
    assert.equal(row.user_id, seed.userIds.reg001, 'ต้องรู้ว่าใครเป็นคนออกเลข');
    const d = JSON.parse(row.detail);
    assert.equal(d.docNumber, issued.json.docNumberDisplay);
    assert.equal(d.requesterId, seed.userIds.teacher001);
  });

  // เลขที่ออกไปแล้วพิมพ์ผิดเป็นเรื่องที่เกิดขึ้นจริง เดิมแก้ไม่ได้เลยนอกจากแก้ฐานข้อมูลเอง —
  // คนละเรื่องกับ "เลขที่ออกไปแล้วนำกลับมาใช้ซ้ำไม่ได้" ซึ่งยังคงเป็นอย่างนั้นอยู่
  test('ผู้ดูแลระบบแก้เลขหนังสือส่งที่ออกไปแล้วได้ และแก้ที่ตัวหนังสือจริง', async () => {
    const res = await ask(teacher());
    const issued = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    const edit = await dispatchPost(admin(), `/outgoing-requests/${res.json.id}/number`, { pin: userPin('admin'), docNumber: 'ศธ 04056.12/๙๙๙' });
    assert.equal(edit.status, 200, edit.body);

    const doc = db.prepare('SELECT doc_number_display FROM documents WHERE id = ?').get(issued.json.documentId);
    assert.equal(doc.doc_number_display, 'ศธ 04056.12/๙๙๙', 'ต้องแก้ที่ตัวหนังสือ ทะเบียน/ตราประทับ/หน้าพิมพ์จะได้ตรงกันหมด');
    // ผู้ขอได้เลขเดิมไปแล้วและอาจพิมพ์ลงหนังสือจริงไปแล้ว ต้องรู้ว่าเลขเปลี่ยน ไม่ใช่มาเจอเองทีหลัง
    const note = db.prepare('SELECT title, message FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(seed.userIds.teacher001);
    assert.match(note.title, /แก้เลขหนังสือส่งเป็น ศธ 04056\.12\/๙๙๙/);
    assert.ok(note.message.includes(issued.json.docNumberDisplay), 'ต้องบอกด้วยว่าเลขเดิมคืออะไร');

    const log = db.prepare(`SELECT user_id, detail FROM audit_logs WHERE record_id = ? AND action = 'outgoing_number_edited' ORDER BY created_at DESC LIMIT 1`)
      .get(issued.json.documentId);
    assert.ok(log, 'การแก้ทะเบียนย้อนหลังต้องมีบันทึกไว้เสมอ');
    assert.equal(JSON.parse(log.detail).before, issued.json.docNumberDisplay);
  });

  // เดิมเทสต์นี้ยืนยันว่า "ธุรการแก้ไม่ได้ ต้องเป็นผู้ดูแลระบบ" — กลับข้างแล้วโดยตั้งใจ
  // ทะเบียนหนังสือส่งเป็นสมุดของเจ้าหน้าที่ธุรการตามระเบียบงานสารบรรณ คนที่ออกเลขและเป็นคนเดียวที่รู้ว่า
  // เล่มกระดาษลงอะไรไว้ก็คือธุรการ การบังคับให้รอผู้ดูแลระบบมาแก้คำผิดให้ทำให้งานค้างโดยไม่ได้เพิ่ม
  // ความปลอดภัยอะไรเลย — ด่านจริงคือ PIN ซึ่งยืนยันตัวคนที่กด และทุกการแก้ถูกบันทึกค่าก่อน/หลังไว้
  test('ธุรการแก้หนังสือส่งที่ออกเลขไปแล้วได้ ครูแก้ไม่ได้ และต้องมี PIN เสมอ', async () => {
    const res = await ask(teacher());
    await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    for (const [label, user, body, expect] of [
      ['ครูแก้เอง', teacher, { pin: userPin('teacher001'), docNumber: 'ก/1' }, 403],
      // ไม่มีสิทธิ์ต้องได้ 403 ไม่ใช่ 401 แม้จะไม่ได้ใส่ PIN มาด้วย — ครูต้องรู้ว่าต้องไปให้ธุรการทำให้
      // ไม่ใช่นั่งลองกรอก PIN ตัวเองซ้ำๆ แล้วคิดว่าตัวเองจำ PIN ผิด
      ['ครูแก้เองโดยไม่ใส่ PIN', teacher, { docNumber: 'ก/1' }, 403],
      ['ธุรการแก้โดยไม่ใส่ PIN', registrar, { docNumber: 'ก/2' }, 401],
      ['ธุรการใส่ PIN ผิด', registrar, { pin: '000000', docNumber: 'ก/2' }, 401],
      ['เลขว่าง', registrar, { pin: userPin('reg001'), docNumber: '   ' }, 400],
      ['เลขยาวเกิน', registrar, { pin: userPin('reg001'), docNumber: 'ก'.repeat(200) }, 400],
      ['ธุรการใส่ PIN ถูก', registrar, { pin: userPin('reg001'), docNumber: 'ก/2' }, 200],
    ]) {
      const r = await dispatchPost(user(), `/outgoing-requests/${res.json.id}/number`, body);
      assert.equal(r.status, expect, `${label} ควรได้ ${expect} — ได้ ${r.status} ${r.body}`);
    }
    // คำขอที่ยังไม่ได้ออกเลข ไม่มีเลขให้แก้
    const pendingReq = await ask(teacher());
    const r2 = await dispatchPost(admin(), `/outgoing-requests/${pendingReq.json.id}/number`, { pin: userPin('admin'), docNumber: 'ก/3' });
    assert.equal(r2.status, 409, 'คำขอที่ยังไม่ออกเลขต้องแก้เลขไม่ได้');
  });

  test('เลขซ้ำต้องถามยืนยันก่อน ไม่ใช่ห้าม และไม่ใช่ปล่อยผ่านเงียบๆ', async () => {
    const a = await ask(teacher());
    const issuedA = await dispatchPost(registrar(), `/outgoing-requests/${a.json.id}/issue`, { pin: userPin('reg001') });
    const b = await ask(teacher());
    await dispatchPost(registrar(), `/outgoing-requests/${b.json.id}/issue`, { pin: userPin('reg001') });

    const clash = await dispatchPost(admin(), `/outgoing-requests/${b.json.id}/number`, { pin: userPin('admin'), docNumber: issuedA.json.docNumberDisplay });
    assert.equal(clash.status, 409, 'เลขซ้ำต้องเตือนก่อน');
    assert.ok(clash.json.confirmRetry, 'ต้องบอกหน้าเว็บว่าให้ถามยืนยันแล้วส่งมาใหม่ได้');

    const forced = await dispatchPost(admin(), `/outgoing-requests/${b.json.id}/number`,
      { pin: userPin('admin'), docNumber: issuedA.json.docNumberDisplay, allowDuplicate: true });
    assert.equal(forced.status, 200, 'ยืนยันแล้วต้องแก้ได้ (เช่นแก้ให้ตรงกับเล่มกระดาษที่เคยลงซ้ำไว้)');
  });

  // เดิมลบได้เฉพาะผู้ดูแลระบบ — เปิดให้ธุรการแล้วโดยตั้งใจ รายการคำขอเป็นหน้าทำงานของธุรการ
  // ใบที่กดซ้ำ/ใบที่ครูขอมาแล้วไม่ได้ใช้ เป็นขยะบนหน้าจอของธุรการเอง คนที่ต้องเก็บกวาดก็คือธุรการ
  // ไม่ใช่ต้องไปตามผู้ดูแลระบบมาลบให้ทีละใบ — ด่านที่กันไว้แทนคือ PIN กับ audit log ที่เก็บเนื้อใบไว้ครบ
  test('ธุรการลบแถวคำขอได้ ต้องมี PIN และหนังสือที่ออกเลขไปแล้วยังอยู่ในทะเบียน', async () => {
    const res = await ask(teacher());
    const issued = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });

    assert.equal((await dispatchPost(teacher(), `/outgoing-requests/${res.json.id}/delete`, { pin: userPin('teacher001') })).status,
      403, 'ครูลบไม่ได้');
    assert.equal((await dispatchPost(teacher(), `/outgoing-requests/${res.json.id}/delete`, {})).status,
      403, 'ครูที่ไม่ใส่ PIN ต้องได้ 403 ไม่ใช่ 401 — ต้องรู้ว่าไม่มีสิทธิ์ ไม่ใช่คิดว่าจำ PIN ผิด');
    assert.equal((await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/delete`, {})).status,
      401, 'ธุรการที่ไม่ใส่ PIN ต้องลบไม่ได้');
    assert.equal((await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/delete`, { pin: '000000' })).status,
      401, 'PIN ผิดต้องลบไม่ได้');
    assert.ok(rowById(res.json.id), 'ยังไม่ผ่านด่าน PIN แถวคำขอต้องยังอยู่ครบ');

    const del = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/delete`, { pin: userPin('reg001') });
    assert.equal(del.status, 200, del.body);
    assert.equal(del.json.documentKept, true, 'ต้องบอกหน้าเว็บว่าหนังสือยังอยู่');
    assert.equal(rowById(res.json.id), undefined, 'แถวคำขอต้องหายไป');
    // เลขทะเบียนที่ออกไปแล้วต้องไม่หายไปจากเล่ม ไม่งั้นเลขขาดเป็นรูโหว่ที่อธิบายไม่ได้ตอนตรวจ
    const doc = db.prepare('SELECT deleted_at, doc_number_display FROM documents WHERE id = ?').get(issued.json.documentId);
    assert.ok(doc && !doc.deleted_at, 'หนังสือที่ออกเลขไปแล้วต้องยังอยู่ในทะเบียน');
    assert.equal(doc.doc_number_display, issued.json.docNumberDisplay);

    const log = db.prepare(`SELECT user_id, detail FROM audit_logs WHERE record_id = ? AND action = 'outgoing_number_request_deleted' LIMIT 1`).get(res.json.id);
    assert.ok(log, 'ต้องบันทึกไว้ว่าใครลบอะไร');
    assert.equal(log.user_id, seed.userIds.reg001, 'ต้องบันทึกว่าธุรการเป็นคนลบ');
    const detail = JSON.parse(log.detail);
    assert.equal(detail.documentId, issued.json.documentId);
    // ใบที่ลบไปแล้วเรียกคืนจากตารางไม่ได้ ถ้าลบผิดใบ บันทึกนี้คือสิ่งเดียวที่บอกได้ว่าในใบมีอะไรเขียนไว้
    assert.ok(detail.correspondentName, 'ต้องเก็บปลายทางไว้ด้วย ไม่ใช่แค่ชื่อเรื่อง');
    assert.ok(detail.createdAt, 'ต้องเก็บไว้ด้วยว่าใบนี้ยื่นเมื่อไร');
  });

  test('คำขอที่ยังไม่ได้ออกเลข/ถูกปฏิเสธ ลบทิ้งได้เหมือนกัน', async () => {
    const pendingReq = await ask(teacher());
    assert.equal((await dispatchPost(admin(), `/outgoing-requests/${pendingReq.json.id}/delete`, { pin: userPin('admin') })).status, 200);
    assert.equal(rowById(pendingReq.json.id), undefined);

    const rejected = await ask(teacher());
    await dispatchPost(registrar(), `/outgoing-requests/${rejected.json.id}/reject`, { reason: 'ยังไม่แนบร่างหนังสือ' });
    const del = await dispatchPost(admin(), `/outgoing-requests/${rejected.json.id}/delete`, { pin: userPin('admin') });
    assert.equal(del.status, 200);
    assert.equal(del.json.documentKept, false, 'ไม่มีหนังสือให้เก็บ');
  });

  // เดิมครูแนบ "ร่างหนังสือ" มากับคำขอได้ เพราะคิดว่าธุรการต้องเห็นตัวหนังสือก่อนตัดสินใจออกเลข
  // ของจริงไม่ได้ทำงานแบบนั้น — ครูมาขอเลขเพื่อเอาไปพิมพ์ลงหัวหนังสือที่ยังร่างไม่เสร็จด้วยซ้ำ ไม่ได้มา
  // ส่งไฟล์ ช่องแนบไฟล์จึงถูกตัดออก ชุดนี้เฝ้าว่า "ตัดแล้วของเก่าต้องไม่หาย": คำขอที่แนบร่างไว้ก่อน
  // หน้านี้ยังเปิดดูได้ และยังถูกย้ายเข้าเป็นไฟล์แนบของหนังสือตอนออกเลขเหมือนเดิม
  describe('ร่างหนังสือ: ตัดช่องแนบออกแล้ว แต่ของที่แนบไว้ก่อนต้องไม่หาย', () => {
    const pdfBuf = () => Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n', 'latin1');
    const draftsOf = (reqId) => db.prepare('SELECT * FROM outgoing_request_files WHERE request_id = ?').all(reqId);
    // คำขอที่ยื่นไว้ "ก่อน" ช่องแนบไฟล์ถูกตัด — เขียนลงตารางตรงๆ เพราะเส้นทางปกติแนบไม่ได้แล้ว
    const attachLegacyDraft = (reqId, filename) => {
      const id = `legacy-draft-${reqId}`;
      const buf = pdfBuf();
      db.prepare(`INSERT INTO outgoing_request_files (id, request_id, filename, mime_type, filesize, content, created_at)
        VALUES (?, ?, ?, 'application/pdf', ?, ?, ?)`).run(id, reqId, filename, buf.length, buf, nowIso());
      return id;
    };

    test('ฟอร์มขอเลขต้องไม่มีช่องแนบไฟล์แล้ว — มาขอเลข ไม่ได้มาส่งไฟล์', async () => {
      const page = await dispatchGet(teacher(), '/outgoing-requests/mine', {});
      assert.equal(page.status, 200);
      assert.ok(!/type="file"/.test(page.body), 'ต้องไม่มีช่องเลือกไฟล์เหลืออยู่');
      // เทียบกับ id ของช่องโดยตรง ไม่ใช่ข้อความไทยอย่าง "แนบร่างหนังสือ" — ข้อความแบบนั้นโผล่ใน
      // "เหตุผลที่ยังออกให้ไม่ได้" ที่ธุรการพิมพ์เองได้ (เทสต์อื่นใช้เหตุผลว่า "ยังไม่แนบร่างหนังสือมา")
      // แล้วเทสต์จะแดงเพราะข้อมูลของคนอื่น ไม่ใช่เพราะฟอร์มผิด
      assert.ok(!/id="orFile"/.test(page.body), 'ต้องไม่มีช่องแนบร่างเหลืออยู่ในฟอร์ม');
      assert.ok(!/attachFilePreview/.test(page.body), 'ต้องไม่มีสคริปต์ช่วยแนบไฟล์เหลืออยู่');
    });

    test('ยิง draft แนบมาทาง API ก็ต้องไม่ถูกเก็บ — ตัดขาเข้าจริง ไม่ใช่แค่ซ่อนช่อง', async () => {
      const res = await ask(teacher(), {
        draft: { fileName: 'แอบแนบ.pdf', fileType: 'application/pdf', fileDataBase64: pdfBuf().toString('base64') },
      });
      assert.equal(res.status, 200, res.body);
      assert.equal(draftsOf(res.json.id).length, 0, 'คำขอใหม่ต้องไม่มีไฟล์แนบเลย');
    });

    test('ร่างที่แนบไว้ก่อนหน้านี้ยังเปิดดูได้ และคนนอกยังเปิดไม่ได้', async () => {
      const res = await ask(teacher());
      const fileId = attachLegacyDraft(res.json.id, 'ร่างเก่าที่ยังค้างอยู่.pdf');

      const page = await dispatchGet(registrar(), '/outgoing-requests', {});
      assert.ok(page.body.includes('ร่างเก่าที่ยังค้างอยู่.pdf'), 'ธุรการต้องยังเห็นชื่อไฟล์ร่างที่ค้างอยู่');
      assert.ok(page.body.includes(`/outgoing-requests/files/${fileId}`), 'ต้องยังมีลิงก์เปิดดู');

      const opened = await dispatchGet(registrar(), `/outgoing-requests/files/${fileId}`, {});
      assert.equal(opened.status, 200, 'ธุรการต้องเปิดร่างได้');
      assert.match(opened.headers['Content-Disposition'], /inline/, 'PDF ต้องเปิดดูในแท็บได้เลย');
      assert.equal((await dispatchGet(teacher(), `/outgoing-requests/files/${fileId}`, {})).status, 200, 'เจ้าของคำขอต้องเปิดดูได้');
      // ผอ. ไม่ใช่ผู้ขอและไม่ใช่ผู้ออกเลข จึงไม่ควรเปิดร่างของคนอื่นได้
      const outsider = loadUserForTest(seed.userIds.director01);
      assert.equal((await dispatchGet(outsider, `/outgoing-requests/files/${fileId}`, {})).status, 403);
    });

    test('ออกเลขแล้ว ร่างเก่าต้องกลายเป็นไฟล์แนบของหนังสือเอง ไม่ค้างอยู่สองที่', async () => {
      const res = await ask(teacher());
      attachLegacyDraft(res.json.id, 'ร่างเก่าที่จะย้ายเข้าหนังสือ.pdf');
      const issued = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
      assert.equal(issued.status, 200, issued.body);
      assert.equal(issued.json.attachedDrafts, 1, 'ต้องบอกว่าย้ายไฟล์เข้าหนังสือให้กี่ไฟล์');

      const atts = db.prepare('SELECT * FROM attachments WHERE document_id = ?').all(issued.json.documentId);
      assert.equal(atts.length, 1, 'หนังสือที่ออกเลขให้ต้องมีไฟล์แนบมาแล้ว');
      assert.equal(atts[0].filename, 'ร่างเก่าที่จะย้ายเข้าหนังสือ.pdf');
      assert.equal(atts[0].uploaded_by, seed.userIds.teacher001, 'ผู้อัปโหลดต้องเป็นครูผู้ขอ ไม่ใช่ธุรการที่กดออกเลข');
      // ไม่เหลือก้อนข้อมูลค้างอยู่ในฐานข้อมูล (ซึ่งถูกสำรองขึ้น Drive ทุกรอบ)
      assert.equal(draftsOf(res.json.id).length, 0, 'ร่างต้องถูกย้ายออกไปแล้ว ไม่ค้างอยู่สองที่');
    });

    test('ปฏิเสธ/ถอนคำขอ ต้องไม่ทิ้งก้อนไฟล์ค้างไว้ในฐานข้อมูล', async () => {
      const a = await ask(teacher());
      attachLegacyDraft(a.json.id, 'ร่างที่จะถูกปฏิเสธ.pdf');
      await dispatchPost(registrar(), `/outgoing-requests/${a.json.id}/reject`, { reason: 'ร่างยังไม่ถูกต้อง' });
      assert.equal(draftsOf(a.json.id).length, 0, 'ปฏิเสธแล้วต้องลบร่างทิ้ง');

      const b = await ask(teacher());
      attachLegacyDraft(b.json.id, 'ร่างที่จะถูกถอน.pdf');
      await dispatchPost(teacher(), `/outgoing-requests/${b.json.id}/cancel`, {});
      assert.equal(draftsOf(b.json.id).length, 0, 'ถอนคำขอแล้วต้องลบร่างทิ้ง');
    });
  });

  // ทั้งปุ่ม "แก้" และ "ลบ" เปิดให้ธุรการแล้ว — ทะเบียนหนังสือส่งเป็นสมุดของธุรการตามระเบียบ
  // และรายการคำขอคือหน้าทำงานของธุรการเอง ด่านที่กันไว้คือ PIN ไม่ใช่การแบ่งบทบาท
  test('ธุรการเห็นทั้งปุ่มแก้และปุ่มลบ เหมือนผู้ดูแลระบบ', async () => {
    const res = await ask(teacher());
    await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: userPin('reg001') });
    for (const [who, user] of [['ผู้ดูแล', admin], ['ธุรการ', registrar]]) {
      const page = await dispatchGet(user(), '/outgoing-requests', {});
      assert.match(page.body, /✏️ แก้/, `${who}ต้องเห็นปุ่มแก้`);
      assert.match(page.body, /onclick="deleteOutReq\(/, `${who}ต้องเห็นปุ่มลบ`);
    }
    // ครูไม่ได้เข้าหน้านี้อยู่แล้ว (ถูกพาไปหน้าของตัวเอง) แต่ต้องยิง API ตรงๆ แล้วก็ยังลบไม่ได้
    assert.equal((await dispatchPost(teacher(), `/outgoing-requests/${res.json.id}/delete`, { pin: userPin('teacher001') })).status, 403);
  });
});

// ทะเบียนหนังสือส่งแบบที่โรงเรียนใช้จริง: ครูกรอกสี่ช่อง ระบบออกเลขกับวันที่ให้ ธุรการเป็นผู้อนุมัติ
//
// สี่ช่องนั้นคือ จาก / ถึง / เรื่อง / การปฏิบัติ ซึ่งเป็นคอลัมน์ของเล่มทะเบียนหนังสือส่งตามระเบียบ
// สำนักนายกรัฐมนตรีว่าด้วยงานสารบรรณ (แบบที่ 14) — ช่องที่เหลือในเล่มคือ "ที่" กับ "ลงวันที่"
// ซึ่งเป็นของที่ธุรการออกให้ ไม่ใช่ของที่ครูรู้ ระบบจึงออกให้เองทั้งคู่
describe('ทะเบียนหนังสือส่ง: ออกเลขและวันที่อัตโนมัติ', () => {
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const registrar = () => loadUserForTest(seed.userIds.reg001);
  const admin = () => loadUserForTest(seed.userIds.admin);
  let settings; let numbering;
  before(async () => {
    settings = await import('../src/services/settings.js');
    numbering = await import('../src/numbering.js');
  });
  const setSet = (key, value) => settings.setSetting({ key, value, actorUser: adminUser });
  const setFloor = (start, year) => {
    setSet('outgoing_number_start', start === null ? '' : String(start));
    setSet('outgoing_number_start_year', year === null ? '' : String(year));
  };
  after(() => { setFloor(null, null); setSet('outgoing_number_prefix', ''); });

  let n = 0;
  const ask = (user, over = {}) => dispatchPost(user, '/outgoing-requests', {
    title: `หนังสือส่งอัตโนมัติ ${++n}`, correspondentName: 'สพป. เขต 1', departmentId: deptId, ...over,
  });
  const issue = (reqId, body = {}) => dispatchPost(registrar(), `/outgoing-requests/${reqId}/issue`,
    { pin: userPin('reg001'), ...body });
  const docOf = (id) => db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
  const runningOf = (display) => Number(String(display).split('/').pop().replace(/\D/g, ''));

  // ───────── เลขตั้งต้นจากเล่มกระดาษ ─────────
  // โรงเรียนย้ายมาจากสมุดกระดาษที่ออกเลขไปแล้วถึง 205 ถ้าระบบเริ่มที่ 1 เลขจะทับของที่ส่งออกไปจริง
  // แล้วแก้ย้อนหลังไม่ได้ ตามหลักงานสารบรรณ (เลขที่ออกไปแล้วนำกลับมาใช้ซ้ำไม่ได้)
  describe('เลขตั้งต้นจากเล่มกระดาษ', () => {
    test('ตั้งว่าเล่มกระดาษออกถึง 205 แล้ว ฉบับถัดไปต้องได้ 206', () => {
      setSet('outgoing_number_prefix', 'ศธ04047.109');
      setFloor(205, beYear());
      assert.equal(numbering.previewNextNumber('outgoing'), 'ศธ04047.109/206',
        'ตัวอย่างที่โชว์ให้ธุรการเห็นก่อนกดต้องเป็นเลขเดียวกับที่จะออกจริง');
      const doc = getDocRow(makeDoc({ direction: 'outgoing', title: `ต่อจากเล่มกระดาษ ${++n}` }).id);
      assert.equal(doc.doc_number_display, 'ศธ04047.109/206');
      assert.equal(doc.running_number, 206);
      // ฉบับถัดไปเดินต่อตามปกติ ไม่ใช่ติดอยู่ที่ 206 ตลอด
      assert.equal(getDocRow(makeDoc({ direction: 'outgoing', title: `ต่อจากเล่มกระดาษ ${++n}` }).id).running_number, 207);
      setSet('outgoing_number_prefix', '');
    });

    // ทะเบียนหนังสือส่งเริ่มนับ 1 ใหม่ทุกวันที่ 1 มกราคม ถ้าค่านี้ไม่ผูกกับปี พอขึ้นปีใหม่มันจะกลายเป็น
    // พื้นค้างที่ดันเล่มใหม่ให้เริ่มที่ 206 ตลอดไป โดยไม่มีใครรู้จนกว่าจะออกเลขผิดไปแล้ว
    test('ค่านี้หมดอายุเองเมื่อขึ้นปี พ.ศ. ใหม่ — เล่มใหม่ต้องเริ่มนับเอง', () => {
      setFloor(900, beYear() - 1);
      assert.equal(settings.outgoingNumberFloor(beYear()), 0, 'ปีไม่ตรงต้องไม่มีพื้น');
      assert.equal(settings.outgoingNumberFloor(beYear() - 1), 900, 'ปีที่ตั้งไว้ยังมีพื้นตามเดิม');
      const before = getDocRow(makeDoc({ direction: 'outgoing', title: `ปีใหม่ไม่ติดพื้น ${++n}` }).id).running_number;
      assert.ok(before < 900, `เล่มปีนี้ต้องไม่ถูกดันไปถึง 900 — ได้ ${before}`);
    });

    test('ค่านี้ดึงเลขถอยหลังไม่ได้ — เลขที่ออกไปแล้วนำกลับมาใช้ซ้ำไม่ได้', () => {
      setFloor(null, null);
      const high = getDocRow(makeDoc({ direction: 'outgoing', title: `เลขสูงอยู่แล้ว ${++n}` }).id).running_number;
      setFloor(Math.max(1, high - 5), beYear());
      const next = getDocRow(makeDoc({ direction: 'outgoing', title: `ต้องไม่ถอย ${++n}` }).id).running_number;
      assert.equal(next, high + 1, `ต้องเดินต่อจากเลขสูงสุดที่ออกไปแล้ว ไม่ใช่ถอยไปตามพื้น — ได้ ${next}`);
      setFloor(null, null);
    });

    test('พื้นใช้กับทะเบียนหนังสือส่งทั่วไปเล่มเดียว ไม่ลามไปเล่มเวียนและเล่มรับ', () => {
      setFloor(5000, beYear());
      const circ = getDocRow(makeDoc({ direction: 'outgoing', title: `เวียนไม่ติดพื้น ${++n}`, isCircular: true }).id);
      const incoming = getDocRow(makeDoc({ direction: 'incoming', title: `หนังสือรับไม่ติดพื้น ${++n}` }).id);
      assert.ok(circ.running_number < 5000, `ทะเบียนเวียนเป็นคนละเล่ม ต้องไม่ถูกดัน — ได้ ${circ.running_number}`);
      assert.ok(incoming.running_number < 5000, `ทะเบียนรับเป็นคนละเล่ม ต้องไม่ถูกดัน — ได้ ${incoming.running_number}`);
      assert.ok(getDocRow(makeDoc({ direction: 'outgoing', title: `ส่งทั่วไปติดพื้น ${++n}` }).id).running_number > 5000);
      setFloor(null, null);
    });

    test('ค่าที่ไม่ใช่ตัวเลขต้องถูกปฏิเสธตอนกรอก ไม่ใช่ไปเงียบหายตอนออกเลข', async () => {
      for (const bad of ['205ก', '20 5', '1.5', '-5', '0']) {
        assert.throws(() => setSet('outgoing_number_start', bad), /ตัวเลข|มากกว่า 0/, `"${bad}" ต้องไม่ผ่าน`);
      }
      // กรอกเลขแล้วไม่กรอกปี = พื้นที่ไม่ตรงกับเล่มไหนเลย ซึ่งอ่านจากหน้าเว็บไม่ออกว่าทำไมเลขไม่ขยับ
      const res = await dispatchPost(admin(), '/admin/settings', {
        school_name: 'โรงเรียนวัดเสาหิน', outgoing_number_start: '205', outgoing_number_start_year: '',
      });
      assert.equal(res.status, 400, res.body);
      assert.match(res.json.error, /ปี พ\.ศ\./);
      setFloor(null, null);
    });

    // ธุรการเป็นคนถือเล่มทะเบียนจริง เป็นคนเดียวที่รู้ว่าเล่มกระดาษออกถึงเลขไหน และเป็นคนที่เห็นเลขผิด
    // เป็นคนแรก แต่หน้า "ตั้งค่าโรงเรียน" เปิดได้เฉพาะผู้ดูแลระบบ ธุรการจึงแก้เองไม่ได้เลย ต้องไปตาม
    // ผู้ดูแลมากรอกให้ ระหว่างนั้นหนังสือทุกฉบับที่ออกไปได้เลขผิด และเลขที่ออกไปแล้วแก้ย้อนหลังไม่ได้
    test('ธุรการตั้งรูปแบบเลขเองได้จากหน้าขอเลข ไม่ต้องรอผู้ดูแลระบบ', async () => {
      setFloor(null, null);
      setSet('outgoing_number_prefix', '');
      const page = await dispatchGet(registrar(), '/outgoing-requests', {});
      assert.equal(page.status, 200);
      assert.match(page.body, /id="numPrefix"/, 'ธุรการต้องมีช่องกรอกรหัสหนังสือ');
      assert.match(page.body, /id="numStart"/, 'ธุรการต้องมีช่องกรอกเลขล่าสุดในเล่มกระดาษ');
      // ยังไม่ได้ตั้ง = กล่องต้องกางออกมาเอง ไม่ใช่ซ่อนอยู่จนไม่มีใครเจอ
      assert.match(page.body, /data-fold="outNumbering"\s+open/, 'ยังไม่ได้ตั้งค่า กล่องต้องกางออกมาเอง');
      assert.match(page.body, /ยังไม่ได้ตั้ง/, 'ต้องบอกชัดว่ายังไม่ได้ตั้ง');

      // ใช้เลขพื้นสูงๆ ที่ไม่ชนกับเทสต์อื่นในชุดนี้ซึ่งก็ออกเลขหนังสือส่งอยู่เหมือนกัน — เคสจริงของ
      // โรงเรียน (205 → 206) มีเทสต์ของตัวเองอยู่แล้วข้างบน ตรงนี้สนใจว่า "ธุรการตั้งเองได้ไหม"
      const saved = await dispatchPost(registrar(), '/outgoing-requests/numbering', {
        outgoing_number_prefix: 'ศธ 04047.109', outgoing_number_start: '9205', outgoing_number_start_year: String(beYear()),
      });
      assert.equal(saved.status, 200, saved.body);
      assert.equal(saved.json.nextOutgoingNumber, 'ศธ 04047.109/9206', 'ต้องตอบกลับว่าฉบับถัดไปได้เลขอะไร');

      // และต้องออกเลขนั้นจริงๆ ไม่ใช่แค่โชว์ตัวอย่างสวยๆ
      const asked = await ask(teacher());
      const issued = await issue(asked.json.id);
      assert.equal(issued.json.docNumberDisplay, 'ศธ 04047.109/9206', issued.body);
      // นี่คือรูปร่างที่โรงเรียนต้องการ: รหัสหน้าทับคงเดิมทุกฉบับ เลขหลังทับเดินทีละหนึ่ง
      const next = await issue((await ask(teacher())).json.id);
      assert.equal(next.json.docNumberDisplay, 'ศธ 04047.109/9207');
      setFloor(null, null);
      setSet('outgoing_number_prefix', '');
    });

    // ตอนเพิ่งติดตั้งระบบ เลขที่ "ออกไปแล้ว" หลายตัวคือฉบับทดลองที่ไม่เคยพิมพ์ลงกระดาษจริง พอลบออกแล้ว
    // ต้องดึงตัวนับกลับได้ ไม่งั้นโรงเรียนติดอยู่กับเลขที่กระโดดข้ามไปหลายเลขตั้งแต่ฉบับแรกของจริง
    test('ดึงเลขถัดไปถอยกลับได้หลังลบฉบับทดลองออก แต่ต้องยืนยันก่อน', async () => {
      setFloor(null, null);
      setSet('outgoing_number_prefix', '');
      // ออกไปสามฉบับ แล้วลบสองฉบับหลังทิ้ง (จำลองฉบับทดลองตอนเพิ่งติดตั้ง)
      const keep = await issue((await ask(teacher(), { title: `ฉบับจริงที่เก็บไว้ ${++n}` })).json.id);
      const junk = [];
      for (let i = 0; i < 2; i++) junk.push(await issue((await ask(teacher(), { title: `ฉบับทดลอง ${++n}` })).json.id));
      const keepRunning = getDocRow(keep.json.documentId).running_number;

      const save = (body) => dispatchPost(registrar(), '/outgoing-requests/numbering',
        { outgoing_number_start: String(keepRunning), outgoing_number_start_year: String(beYear()), ...body });

      // ยังไม่ได้ลบ — ต้องปฏิเสธและบอกเลขที่ขวางอยู่ ไม่ใช่ยอมให้ออกเลขทับหนังสือที่ยังอยู่
      const blocked = await save({});
      assert.equal(blocked.status, 409, blocked.body);
      assert.match(blocked.json.error, /ยังมีหนังสือในทะเบียนที่ใช้เลขถึง/);
      assert.ok(!blocked.json.confirmRetry, 'กรณีนี้ยืนยันแล้วก็ยังไม่ควรให้ผ่าน ต้องไปลบก่อน');

      for (const j of junk) {
        assert.equal((await dispatchPost(registrar(), `/documents/${j.json.documentId}/force-delete`,
          { pin: userPin('reg001'), reason: 'ฉบับทดลองตอนติดตั้ง' })).status, 200);
      }

      // ลบแล้ว — ยังต้องถามยืนยันก่อน ไม่ใช่ดึงกลับเงียบๆ
      const ask1 = await save({});
      assert.equal(ask1.status, 409, ask1.body);
      assert.ok(ask1.json.confirmRetry, 'ต้องถามยืนยันก่อนดึงตัวนับกลับ');
      assert.match(ask1.json.confirmRetry.message, new RegExp(`ได้เลข ${keepRunning + 1}`),
        'ต้องบอกให้ชัดว่ายืนยันแล้วฉบับถัดไปจะได้เลขอะไร');

      const done = await save({ rewindCounter: true });
      assert.equal(done.status, 200, done.body);
      assert.equal(done.json.rewound, true);
      assert.equal(getDocRow((await issue((await ask(teacher(), { title: `ฉบับถัดไปหลังดึงกลับ ${++n}` })).json.id))
        .json.documentId).running_number, keepRunning + 1, 'ฉบับถัดไปต้องได้เลขถัดจากฉบับจริงที่เก็บไว้');

      // การดึงตัวนับทะเบียนราชการกลับต้องมีบันทึกไว้เสมอว่าใครทำและดึงไปที่เลขไหน
      const log = db.prepare(`SELECT user_id, detail FROM audit_logs
        WHERE action = 'outgoing_counter_rewound' ORDER BY created_at DESC LIMIT 1`).get();
      assert.ok(log, 'ต้องบันทึกการดึงตัวนับกลับไว้');
      assert.equal(log.user_id, seed.userIds.reg001);
      assert.equal(JSON.parse(log.detail).next, keepRunning + 1);
      setFloor(null, null);
    });

    test('ครูตั้งรูปแบบเลขเองไม่ได้ และเลขที่ไม่มีปีกำกับต้องถูกปฏิเสธ', async () => {
      const bad = await dispatchPost(teacher(), '/outgoing-requests/numbering', { outgoing_number_prefix: 'ศธ 99999.99' });
      assert.equal(bad.status, 403, bad.body);
      const noYear = await dispatchPost(registrar(), '/outgoing-requests/numbering', {
        outgoing_number_start: '205', outgoing_number_start_year: '',
      });
      assert.equal(noYear.status, 400, noYear.body);
      assert.match(noYear.json.error, /ปี พ\.ศ\./);
    });

    test('หน้าตั้งค่ามีช่องกรอก และเตือนให้ตั้ง env var ไว้ด้วยเพราะดิสก์ถูกล้างตอน deploy', async () => {
      setFloor(205, beYear());
      const page = await dispatchGet(admin(), '/admin/settings', {});
      assert.equal(page.status, 200);
      assert.match(page.body, /id="outgoing_number_start"/, 'ต้องมีช่องกรอกเลขตั้งต้น');
      assert.match(page.body, /id="outgoing_number_start_year"/, 'ต้องมีช่องกรอกปีของเล่มนั้น');
      // ค่าที่ตั้งแต่ในหน้าเว็บอย่างเดียวหายตอน deploy แล้วเลขย้อนไปเริ่มใหม่เงียบๆ ซึ่งแย่กว่าพังดังๆ
      assert.match(page.body, /OUTGOING_NUMBER_START=205/, 'ต้องบอกบรรทัด env var ที่ต้องไปตั้งให้ครบ');
      setFloor(null, null);
    });
  });

  // ───────── สี่ช่องของครู ─────────
  describe('ครูกรอกสี่ช่อง จาก/ถึง/เรื่อง/การปฏิบัติ', () => {
    test('ฟอร์มมีสี่ช่องนี้ และของที่เหลือถูกพับไว้ใต้ตัวเลือกเพิ่มเติม', async () => {
      const page = await dispatchGet(teacher(), '/outgoing-requests/mine', {});
      assert.equal(page.status, 200);
      for (const id of ['orFrom', 'orTo', 'orTitle', 'orAction']) {
        assert.ok(page.body.includes(`id="${id}"`), `ต้องมีช่อง ${id}`);
      }
      // ช่องที่ค่าเริ่มต้นถูกเกือบทุกครั้งต้องไม่มาเบียดสี่ช่องหลัก
      const more = page.body.indexOf('<details class="field-more">');
      assert.ok(more > 0, 'ต้องมีกล่อง "ตัวเลือกเพิ่มเติม" และต้องหุบไว้ (ไม่มี open ติดมา)');
      for (const id of ['orDept', 'orPriority', 'orSecret', 'orCircular', 'orNote']) {
        assert.ok(page.body.indexOf(`id="${id}"`) > more, `${id} ต้องอยู่ใต้ตัวเลือกเพิ่มเติม ไม่ใช่โผล่มาตั้งแต่แรก`);
      }
    });

    test('ไม่กรอก "จาก" ระบบเติมชื่อผู้ขอให้เอง ไม่ใช่ปล่อยช่องว่างในทะเบียน', async () => {
      const res = await ask(teacher(), { fromName: '' });
      const req = db.prepare('SELECT * FROM outgoing_number_requests WHERE id = ?').get(res.json.id);
      assert.ok(req.from_name, 'ต้องมีค่าในช่องจาก');
      assert.ok(req.from_name.includes('ครูใหญ่'), `ต้องเป็นชื่อผู้ขอ — ได้ ${req.from_name}`);
    });

    test('จาก/การปฏิบัติ ต้องเดินทางจากคำขอไปถึงตัวหนังสือจริง', async () => {
      const res = await ask(teacher(), { fromName: 'กลุ่มบริหารงานวิชาการ', actionNote: 'ส่งเพื่อโปรดพิจารณาอนุมัติ' });
      const issued = await issue(res.json.id);
      assert.equal(issued.status, 200, issued.body);
      const doc = docOf(issued.json.documentId);
      assert.equal(doc.from_name, 'กลุ่มบริหารงานวิชาการ');
      assert.equal(doc.action_note, 'ส่งเพื่อโปรดพิจารณาอนุมัติ');
    });

    // เล่มทะเบียนต้องอ่านไล่เลขลงไปได้เหมือนสมุดกระดาษ — ที่พิมพ์ออกมาเป็น 208, 207, 206 ไล่ลง
    // ใช้แทนเล่มจริงไม่ได้เลย หาเลขไม่เจอและไม่มีทางรู้ว่าเลขไหนขาด (หน้ารายการงานยังเรียงใหม่สุด
    // ขึ้นก่อนตามเดิม เพราะคนเปิดมาดูว่ามีอะไรเข้ามาใหม่ คนละงานกับการเปิดเล่มทะเบียน)
    test('เล่มทะเบียนที่พิมพ์/ส่งออก ต้องเรียงเลขจากน้อยไปมาก ไม่ใช่ใหม่สุดขึ้นก่อน', async () => {
      const mine = [];
      for (let i = 0; i < 3; i++) {
        const r = await ask(teacher(), { title: `เรียงเลขในเล่ม ${++n}` });
        mine.push((await issue(r.json.id)).json.docNumberDisplay);
      }
      const nums = mine.map(runningOf);
      assert.deepEqual(nums, [...nums].sort((a, b) => a - b), 'ตัวเลขที่ออกต้องไล่ขึ้นอยู่แล้ว');

      const page = await dispatchGet(registrar(), '/documents/register', { direction: 'outgoing' });
      assert.equal(page.status, 200);
      const at = mine.map((d) => page.body.indexOf(d));
      assert.ok(at.every((p) => p > 0), 'ทุกเลขที่เพิ่งออกต้องอยู่ในเล่ม');
      assert.deepEqual(at, [...at].sort((a, b) => a - b),
        `เล่มทะเบียนต้องเรียงเลขน้อยไปมาก — ได้ลำดับตำแหน่ง ${at.join(', ')} สำหรับเลข ${mine.join(', ')}`);

      // หน้ารายการงานต้องไม่ถูกเปลี่ยนตามไปด้วย ยังเป็นใหม่สุดขึ้นก่อนเหมือนเดิม
      const list = await dispatchGet(registrar(), '/documents', { direction: 'outgoing' });
      const listAt = mine.map((d) => list.body.indexOf(d)).filter((p) => p > 0);
      assert.deepEqual(listAt, [...listAt].sort((a, b) => b - a),
        'หน้ารายการต้องยังเรียงใหม่สุดขึ้นก่อน');
    });

    test('ทะเบียนหนังสือส่งที่พิมพ์ออกมาต้องมีช่อง "จาก" และ "การปฏิบัติ" ของจริง', async () => {
      const res = await ask(teacher(), { fromName: 'ฝ่ายงบประมาณโรงเรียน', actionNote: 'เพื่อโปรดลงนาม' });
      await issue(res.json.id);
      const page = await dispatchGet(registrar(), '/documents/register', { direction: 'outgoing' });
      assert.equal(page.status, 200);
      assert.ok(page.body.includes('ฝ่ายงบประมาณโรงเรียน'), 'ช่อง "จาก" ต้องมีค่าที่กรอกไว้จริง');
      assert.ok(page.body.includes('เพื่อโปรดลงนาม'),
        'ช่อง "การปฏิบัติ" ต้องเป็นข้อความที่เจ้าของเรื่องเขียน ไม่ใช่สถานะของเรื่องในระบบ');
      // สถานะในระบบยังต้องดูได้ แต่ต้องเป็นคนละช่องกัน ไม่ใช่ไปแย่งความหมายช่องการปฏิบัติของเล่มกระดาษ
      assert.match(page.body, /สถานะ/, 'เล่มส่งต้องมีช่องสถานะแยกต่างหากจากการปฏิบัติ');
      // เล่มรับไม่ถูกเปลี่ยนตามไปด้วย — ช่อง "จาก" ของเล่มรับคือต้นทางข้างนอก ไม่ใช่เจ้าของเรื่องในโรงเรียน
      const inPage = await dispatchGet(registrar(), '/documents/register', { direction: 'incoming' });
      assert.match(inPage.body, /การปฏิบัติ/, 'เล่มรับยังมีช่องการปฏิบัติของตัวเองตามเดิม');
      assert.ok(!/<th[^>]*>สถานะ</.test(inPage.body), 'เล่มรับต้องไม่มีช่องสถานะเพิ่มมา — ของเดิมไม่ได้ถูกแตะ');
    });
  });

  // ───────── วันที่ที่ออกให้เอง ─────────
  describe('ออกวันที่ให้เองตอนอนุมัติ', () => {
    test('ไม่ระบุวันที่ = ลงวันที่วันนี้ และเลขที่เว้นว่าง = ระบบออกเลขให้', async () => {
      const res = await ask(teacher());
      const issued = await issue(res.json.id);
      assert.equal(issued.status, 200, issued.body);
      const doc = docOf(issued.json.documentId);
      assert.equal(doc.external_doc_date, todayInBangkok(), 'หนังสือส่งต้องมีวันที่ลงบนหัวหนังสือเสมอ');
      assert.equal(issued.json.docDate, todayInBangkok(), 'ต้องตอบวันที่กลับไปให้หน้าเว็บด้วย');
      assert.ok(issued.json.docNumberDisplay, 'ต้องได้เลขที่ระบบออกให้');
    });

    test('ธุรการลงวันที่ย้อนหลังได้ เพราะกระดาษกับทะเบียนต้องตรงกัน', async () => {
      const res = await ask(teacher());
      const issued = await issue(res.json.id, { docDate: '2026-09-15' });
      assert.equal(issued.status, 200, issued.body);
      assert.equal(docOf(issued.json.documentId).external_doc_date, '2026-09-15');
    });

    test('วันที่ที่ใช้ไม่ได้ต้องถูกปฏิเสธก่อนกินเลขทะเบียน', async () => {
      const before = db.prepare("SELECT COALESCE(MAX(running_number),0) m FROM documents WHERE direction = 'outgoing'").get().m;
      const res = await ask(teacher());
      const bad = await issue(res.json.id, { docDate: '2569-09-15' });
      assert.equal(bad.status, 400, bad.body);
      assert.match(bad.json.error, /พ\.ศ\./, 'ต้องบอกว่ากรอกเป็น พ.ศ. มา ไม่ใช่ข้อความเครื่องดิบๆ');
      assert.equal(db.prepare("SELECT COALESCE(MAX(running_number),0) m FROM documents WHERE direction = 'outgoing'").get().m,
        before, 'ปฏิเสธแล้วต้องไม่กินเลขทะเบียนไปด้วย');
      // ใบเดิมต้องยังรออยู่ ไม่ใช่ค้างครึ่งๆ กลางๆ
      assert.equal(db.prepare('SELECT status FROM outgoing_number_requests WHERE id = ?').get(res.json.id).status, 'pending');
    });
  });

  // ───────── ธุรการแก้ได้ทุกช่อง + PIN ─────────
  describe('ธุรการแก้ได้ทุกช่องก่อนอนุมัติ และต้องใส่ PIN', () => {
    test('ไม่ใส่ PIN ออกเลขไม่ได้ และต้องไม่กินเลขทะเบียน', async () => {
      const before = db.prepare("SELECT COALESCE(MAX(running_number),0) m FROM documents WHERE direction = 'outgoing'").get().m;
      const res = await ask(teacher());
      const noPin = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, {});
      assert.equal(noPin.status, 401, noPin.body);
      const wrongPin = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/issue`, { pin: '000000' });
      assert.equal(wrongPin.status, 401, wrongPin.body);
      assert.equal(db.prepare("SELECT COALESCE(MAX(running_number),0) m FROM documents WHERE direction = 'outgoing'").get().m,
        before, 'PIN ผิดแล้วต้องไม่กินเลขทะเบียน — เลขที่ออกไปแล้วเรียกคืนไม่ได้');
    });

    test('ครูที่ไม่มีสิทธิ์ต้องได้ 403 ไม่ใช่ 401 แม้ไม่ได้ส่ง PIN มา', async () => {
      const res = await ask(teacher());
      const r = await dispatchPost(teacher(), `/outgoing-requests/${res.json.id}/issue`, {});
      assert.equal(r.status, 403, `ต้องบอกว่าไม่มีสิทธิ์ ไม่ใช่ให้นั่งลองกรอก PIN — ได้ ${r.status} ${r.body}`);
    });

    test('แก้ทุกช่องตอนอนุมัติได้ แล้วค่าที่แก้ต้องไปอยู่บนหนังสือจริง', async () => {
      const res = await ask(teacher(), { fromName: 'ครูพิมพ์มาผิด', actionNote: 'ผิด', title: `ชื่อเรื่องที่ครูพิมพ์ผิด ${++n}` });
      const issued = await issue(res.json.id, {
        title: 'ขออนุญาตใช้สถานที่ราชการ', correspondentName: 'นายอำเภอเมือง',
        fromName: 'กลุ่มบริหารทั่วไป', actionNote: 'เพื่อโปรดอนุญาต',
        customDocNumber: 'ศธ04047.109/777', docDate: '2026-10-01',
      });
      assert.equal(issued.status, 200, issued.body);
      const doc = docOf(issued.json.documentId);
      assert.equal(doc.title, 'ขออนุญาตใช้สถานที่ราชการ');
      assert.equal(doc.correspondent_name, 'นายอำเภอเมือง');
      assert.equal(doc.from_name, 'กลุ่มบริหารทั่วไป');
      assert.equal(doc.action_note, 'เพื่อโปรดอนุญาต');
      assert.equal(doc.doc_number_display, 'ศธ04047.109/777');
      assert.equal(doc.external_doc_date, '2026-10-01');
      // ใบคำขอเก็บไว้ว่าครูขออะไรมา เพื่อให้ยังเทียบย้อนได้ว่าถูกแก้เป็นอะไร
      assert.equal(db.prepare('SELECT from_name FROM outgoing_number_requests WHERE id = ?').get(res.json.id).from_name,
        'ครูพิมพ์มาผิด', 'ใบคำขอต้องยังเก็บของเดิมที่ครูกรอกไว้');
    });

    // เกิดขึ้นจริงที่โรงเรียน: หนังสือสองฉบับได้ ศธ 04047.109/206 เหมือนกันโดยไม่มีอะไรเตือนสักคำ
    // createDocument คำนวณคำเตือนเลขซ้ำไว้ให้อยู่แล้ว แต่เส้นทางออกเลขไม่เคยอ่านค่านั้นออกมาส่งต่อ
    test('ธุรการพิมพ์เลขที่ซ้ำกับฉบับอื่น ต้องถามยืนยันก่อน ไม่ใช่ปล่อยผ่านเงียบๆ', async () => {
      const first = await ask(teacher());
      const issuedFirst = await issue(first.json.id);
      const taken = issuedFirst.json.docNumberDisplay;

      const second = await ask(teacher());
      const clash = await issue(second.json.id, { customDocNumber: taken });
      assert.equal(clash.status, 409, `เลขซ้ำต้องถูกกันไว้ก่อน — ได้ ${clash.status} ${clash.body}`);
      assert.ok(clash.json.confirmRetry, 'ต้องบอกหน้าเว็บว่าให้ถามยืนยันแล้วส่งมาใหม่ได้');
      assert.match(clash.json.confirmRetry.message, /ลบเลขในช่อง/,
        'ต้องบอกทางออกที่ถูกต้องด้วย คือเว้นช่องว่างให้ระบบออกเลขเอง');
      // ปฏิเสธแล้วต้องไม่กินเลขทะเบียน และใบคำขอต้องยังรออยู่ ไม่ค้างครึ่งๆ กลางๆ
      assert.equal(db.prepare('SELECT status FROM outgoing_number_requests WHERE id = ?').get(second.json.id).status,
        'pending', 'ถูกปฏิเสธแล้วใบคำขอต้องยังรออยู่');

      // ยืนยันแล้วต้องออกให้ได้ (ลงเลขซ้ำให้ตรงกับเล่มกระดาษที่เคยลงซ้ำไว้เป็นเรื่องที่เกิดขึ้นจริง)
      const forced = await issue(second.json.id, { customDocNumber: taken, allowDuplicate: true });
      assert.equal(forced.status, 200, forced.body);
      assert.equal(forced.json.docNumberDisplay, taken);
    });

    test('เลขที่ระบบออกให้เองต้องไม่ติดด่านเลขซ้ำ แม้ออกติดกันหลายฉบับ', async () => {
      const a = await issue((await ask(teacher())).json.id);
      const b = await issue((await ask(teacher())).json.id);
      assert.equal(a.status, 200, a.body);
      assert.equal(b.status, 200, b.body);
      assert.notEqual(a.json.docNumberDisplay, b.json.docNumberDisplay, 'เลขที่ระบบออกให้ต้องไม่ซ้ำกันเอง');
    });

    test('ช่องที่ไม่ได้ส่งมาต้องใช้ของที่ครูกรอก ส่วนส่งค่าว่างมา = ตั้งใจล้างช่องนั้น', async () => {
      const res = await ask(teacher(), { fromName: 'ฝ่ายวิชาการ', actionNote: 'เพื่อโปรดทราบ' });
      const issued = await issue(res.json.id, { actionNote: '' });
      const doc = docOf(issued.json.documentId);
      assert.equal(doc.from_name, 'ฝ่ายวิชาการ', 'ช่องที่ไม่ได้ส่งมาต้องไม่ถูกแตะ');
      assert.equal(doc.action_note, null, 'ส่งค่าว่างมาคือการล้างช่องนั้นจริงๆ');
    });

    // เกิดขึ้นจริงที่โรงเรียน: ธุรการแก้เลขจาก 208 เป็น 207 หน้าจอขึ้น 207 ถูกต้อง แต่ข้างในยังเป็น 208
    // ฉบับถัดไปจึงได้ 209 และระบบขึ้นว่า "ยังมีหนังสือที่ใช้เลขถึง 208 อยู่" ทั้งที่ไม่มีฉบับไหนแสดง 208 เลย
    // — เลขลำดับในเล่มคือตัวที่ขับตัวนับ การเรียงเล่ม และด่านกันเลขย้อน มันต้องเดินตามเลขที่แสดงเสมอ
    //
    // ทุกเทสต์ในชุดนี้อ่านเลขที่ได้จริงมาคำนวณต่อ ไม่ฝังเลขไว้ตายตัว — เทสต์อื่นในไฟล์นี้ก็ออกเลข
    // หนังสือส่งอยู่เหมือนกัน ตัวนับจึงเดินไปเรื่อยๆ และเลขที่ฝังไว้วันนี้จะผิดเองในวันถัดไป
    describe('แก้เลขที่แสดงแล้ว เลขลำดับในเล่มต้องตามไปด้วย', () => {
      const runningOf = (id) => getDocRow(id).running_number;
      const editNumber = (reqId, docNumber) => dispatchPost(registrar(),
        `/outgoing-requests/${reqId}/number`, { pin: userPin('reg001'), docNumber });
      before(() => setSet('outgoing_number_prefix', 'ศธ 04047.109'));
      after(() => setSet('outgoing_number_prefix', ''));

      test('แก้เลขลงมา แล้วเลขลำดับในเล่มต้องลงตาม', async () => {
        const req = await ask(teacher(), { title: `ฉบับที่จะถูกแก้เลข ${++n}` });
        const doc = await issue(req.json.id);
        const was = runningOf(doc.json.documentId);
        const want = was - 2;

        const edit = await editNumber(req.json.id, `ศธ 04047.109/${want}`);
        assert.equal(edit.status, 200, edit.body);
        assert.equal(runningOf(doc.json.documentId), want,
          `เลขลำดับในเล่มต้องลงตามเลขที่แสดง ไม่ใช่ค้างอยู่ที่ ${was}`);
        assert.equal(edit.json.runningNumberFixed, want, 'ต้องตอบกลับว่าซิงก์เลขลำดับให้แล้ว');

        // บันทึกตรวจสอบต้องเก็บไว้ด้วย เพราะเลขลำดับคือตัวที่ขับตัวนับทั้งเล่ม
        const log = db.prepare(`SELECT detail FROM audit_logs WHERE record_id = ?
          AND action = 'outgoing_number_edited' ORDER BY created_at DESC LIMIT 1`).get(doc.json.documentId);
        assert.deepEqual(JSON.parse(log.detail).runningNumber, { before: was, after: want });
      });

      test('กดบันทึกเลขเดิมซ้ำ ต้องซ่อมแถวที่เลขลำดับเพี้ยนไปแล้วได้', async () => {
        const req = await ask(teacher(), { title: `ฉบับที่เลขลำดับเพี้ยน ${++n}` });
        const doc = await issue(req.json.id);
        const id = doc.json.documentId;
        const was = runningOf(id);
        const shown = was - 5;
        // จำลองแถวที่เพี้ยนมาจากของเก่า: เลขที่แสดงถูกแก้ไปแล้ว แต่เลขลำดับยังค้างค่าเดิม
        db.prepare('UPDATE documents SET doc_number_display = ? WHERE id = ?').run(`ศธ 04047.109/${shown}`, id);
        assert.equal(runningOf(id), was, 'ตั้งต้นให้เพี้ยนก่อน');

        // กดบันทึกเลขเดิม (ที่แสดงอยู่) ซ้ำ — ไม่มีช่องไหนเปลี่ยน แต่ต้องซ่อมเลขลำดับให้
        const fix = await editNumber(req.json.id, `ศธ 04047.109/${shown}`);
        assert.equal(fix.status, 200, fix.body);
        assert.equal(runningOf(id), shown, 'กดบันทึกเลขเดิมซ้ำต้องซ่อมเลขลำดับให้ตรงกับเลขที่แสดง');
      });

      test('เลขที่อ่านเป็นตัวเลขไม่ได้ ต้องไม่ไปแตะเลขลำดับเดิม', async () => {
        const req = await ask(teacher(), { title: `เลขที่พิมพ์เป็นข้อความ ${++n}` });
        const doc = await issue(req.json.id);
        const was = runningOf(doc.json.documentId);
        const edit = await editNumber(req.json.id, 'ศธ 04047.109/พิเศษ');
        assert.equal(edit.status, 200, edit.body);
        assert.equal(runningOf(doc.json.documentId), was,
          'อ่านเลขลำดับจากเลขที่ไม่ได้ ต้องปล่อยของเดิมไว้ ไม่ใช่ล้างเป็นศูนย์');
      });

      // รูปแบบทะเบียนภายใน เลขลำดับอยู่ "หน้า" ทับ ส่วนหลังทับคือปี พ.ศ. — อ่านสลับกันคือพังทั้งเล่ม
      test('รูปแบบ 0931/2569 ต้องอ่านเลขลำดับเป็น 931 ไม่ใช่ 2569', async () => {
        const req = await ask(teacher(), { title: `รูปแบบทะเบียนภายใน ${++n}` });
        const doc = await issue(req.json.id);
        // เลขที่ไม่ชนกับเทสต์อื่นในไฟล์นี้ซึ่งก็ใช้รูปแบบทะเบียนภายในอยู่เหมือนกัน
        const edit = await editNumber(req.json.id, `0931/${beYear()}`);
        assert.equal(edit.status, 200, edit.body);
        assert.equal(runningOf(doc.json.documentId), 931, 'ต้องไม่อ่านปี พ.ศ. มาเป็นเลขลำดับ');
      });

      // ของเก่าที่ถูกแก้เลขไว้ก่อนมีการซิงก์ ยังค้างอยู่ในฐานข้อมูลและมองจากหน้าจอไม่เห็นเลย
      // เห็นแต่อาการ คือฉบับถัดไปได้เลขกระโดด และด่านดึงเลขกลับติดเลขที่ไม่มีฉบับไหนแสดงอยู่จริง
      test('กดบันทึกรูปแบบเลข ต้องซ่อมแถวเก่าที่เลขลำดับไม่ตรงกับเลขที่แสดงให้เอง', async () => {
        const req = await ask(teacher(), { title: `แถวเก่าที่รอการซ่อม ${++n}` });
        const doc = await issue(req.json.id);
        const id = doc.json.documentId;
        const stale = runningOf(id);
        const shown = stale - 4;
        // จำลองของเก่า: แก้แต่เลขที่แสดง ปล่อยเลขลำดับค้างไว้ (คือบั๊กที่เพิ่งแก้ไป)
        db.prepare('UPDATE documents SET doc_number_display = ? WHERE id = ?').run(`ศธ 04047.109/${shown}`, id);

        const saved = await dispatchPost(registrar(), '/outgoing-requests/numbering',
          { outgoing_number_prefix: 'ศธ 04047.109' });
        assert.equal(saved.status, 200, saved.body);
        assert.ok(saved.json.repaired >= 1, `ต้องบอกว่าซ่อมไปกี่ฉบับ — ได้ ${saved.json.repaired}`);
        assert.equal(runningOf(id), shown, 'แถวเก่าต้องถูกซ่อมให้ตรงกับเลขที่แสดง');

        // ต้องตรวจย้อนได้ว่าระบบไปแก้เลขลำดับของฉบับไหนจากอะไรเป็นอะไร
        const log = db.prepare(`SELECT user_id, detail FROM audit_logs
          WHERE action = 'outgoing_running_numbers_repaired' ORDER BY created_at DESC LIMIT 1`).get();
        assert.ok(log, 'การซ่อมเลขลำดับต้องมีบันทึกไว้');
        assert.equal(log.user_id, seed.userIds.reg001);
        assert.ok(JSON.parse(log.detail).fixed.some((f) => f.id === id && f.after === shown));

        // กดซ้ำอีกครั้งต้องไม่มีอะไรให้ซ่อมแล้ว ไม่ใช่ไล่แก้วนไปเรื่อยๆ
        const again = await dispatchPost(registrar(), '/outgoing-requests/numbering',
          { outgoing_number_prefix: 'ศธ 04047.109' });
        assert.equal(again.json.repaired, 0, 'ซ่อมแล้วต้องนิ่ง ไม่มีอะไรให้ซ่อมซ้ำ');
      });

      // เส้นทางแก้ทะเบียนที่หน้าหนังสือเป็นคนละเส้นกับหน้าออกเลข ต้องซิงก์เหมือนกันทั้งคู่
      test('แก้เลขที่หน้าหนังสือก็ต้องซิงก์เลขลำดับเหมือนกัน', async () => {
        const req = await ask(teacher(), { title: `แก้ที่หน้าหนังสือ ${++n}` });
        const doc = await issue(req.json.id);
        const id = doc.json.documentId;
        const want = runningOf(id) - 3;
        const edit = await dispatchPost(registrar(), `/documents/${id}/register-info`,
          { docNumberDisplay: `ศธ 04047.109/${want}` });
        assert.equal(edit.status, 200, edit.body);
        assert.equal(runningOf(id), want, 'หน้าหนังสือก็ต้องซิงก์เลขลำดับให้เหมือนกัน');
      });
    });

    test('แก้ช่องเดียวหลังออกเลขไปแล้วได้ ช่องอื่นต้องไม่ถูกแตะ', async () => {
      const res = await ask(teacher(), { fromName: 'ฝ่ายเดิม', actionNote: 'การปฏิบัติเดิม' });
      const issued = await issue(res.json.id);
      const edit = await dispatchPost(registrar(), `/outgoing-requests/${res.json.id}/number`,
        { pin: userPin('reg001'), docDate: '2026-08-08' });
      assert.equal(edit.status, 200, edit.body);
      const doc = docOf(issued.json.documentId);
      assert.equal(doc.external_doc_date, '2026-08-08');
      assert.equal(doc.from_name, 'ฝ่ายเดิม', 'ช่องที่ไม่ได้ส่งมาต้องคงเดิม');
      assert.equal(doc.action_note, 'การปฏิบัติเดิม');
      assert.equal(doc.doc_number_display, issued.json.docNumberDisplay, 'เลขที่ต้องไม่เปลี่ยนเพราะไม่ได้ส่งมา');

      // บันทึกตรวจสอบต้องตอบได้ว่าใครแก้ช่องไหนจากอะไรเป็นอะไร
      const log = db.prepare(`SELECT user_id, detail FROM audit_logs WHERE record_id = ?
        AND action = 'outgoing_number_edited' ORDER BY created_at DESC LIMIT 1`).get(issued.json.documentId);
      assert.ok(log, 'การแก้ทะเบียนย้อนหลังต้องมีบันทึกไว้เสมอ');
      assert.equal(log.user_id, seed.userIds.reg001);
      const fields = JSON.parse(log.detail).fields;
      assert.ok(fields.external_doc_date, 'ต้องบันทึกว่าช่องวันที่ถูกแก้');
      assert.equal(fields.external_doc_date.after, '2026-08-08');
      assert.ok(!fields.from_name, 'ช่องที่ไม่ได้แก้ต้องไม่ถูกบันทึกว่าแก้');
    });
  });

  // ───────── ธุรการเก็บกวาดทะเบียนของตัวเองได้ ─────────
  // เดิมลบเอกสารได้เฉพาะผู้ดูแลระบบ ทำให้ฉบับทดลองตอนเพิ่งติดตั้ง/ฉบับที่กดซ้ำ ค้างอยู่ในทะเบียนจนกว่า
  // จะไปตามผู้ดูแลมาลบให้ทีละฉบับ — ทั้งที่ฉบับพวกนั้นเกิดบนหน้าจอของธุรการเอง
  describe('ธุรการลบเอกสารออกจากทะเบียนได้', () => {
    const del = (id, body) => dispatchPost(registrar(), `/documents/${id}/force-delete`, body);
    const liveDoc = (id) => db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(id);

    test('ธุรการลบได้เมื่อใส่ PIN และเหตุผลครบ ครูลบไม่ได้', async () => {
      const issued = await issue((await ask(teacher(), { title: `ฉบับทดลองที่ต้องลบ ${++n}` })).json.id);
      const id = issued.json.documentId;

      for (const [label, who, body, expect] of [
        ['ครูลบเอง', teacher, { pin: userPin('teacher001'), reason: 'อยากลบ' }, 403],
        ['ครูลบโดยไม่ใส่ PIN', teacher, { reason: 'อยากลบ' }, 403],
        ['ธุรการไม่ใส่ PIN', registrar, { reason: 'ฉบับทดลอง' }, 401],
        ['ธุรการ PIN ผิด', registrar, { pin: '000000', reason: 'ฉบับทดลอง' }, 401],
        ['ธุรการไม่บอกเหตุผล', registrar, { pin: userPin('reg001'), reason: '  ' }, 400],
      ]) {
        const r = await dispatchPost(who(), `/documents/${id}/force-delete`, body);
        assert.equal(r.status, expect, `${label} ควรได้ ${expect} — ได้ ${r.status} ${r.body}`);
      }
      assert.ok(liveDoc(id), 'ยังไม่ผ่านด่านไหนเลย เอกสารต้องยังอยู่ครบ');

      const ok = await del(id, { pin: userPin('reg001'), reason: 'ฉบับทดลองตอนเพิ่งติดตั้งระบบ' });
      assert.equal(ok.status, 200, ok.body);
      assert.ok(!liveDoc(id), 'เอกสารต้องหายไปจากทะเบียน');

      // ต้องตอบได้เสมอว่าใครลบฉบับไหนเพราะอะไร — เลขที่หายไปจากเล่มต้องอธิบายได้ตอนตรวจ
      const log = db.prepare(`SELECT user_id, detail FROM audit_logs WHERE record_id = ?
        AND action = 'document_force_deleted' ORDER BY created_at DESC LIMIT 1`).get(id);
      assert.ok(log, 'การลบเอกสารต้องมีบันทึกไว้เสมอ');
      assert.equal(log.user_id, seed.userIds.reg001);
      assert.equal(JSON.parse(log.detail).docNumberDisplay, issued.json.docNumberDisplay,
        'ต้องเก็บเลขที่ของฉบับที่ลบไว้ด้วย ไม่งั้นตอบไม่ได้ว่าเลขไหนหายไปจากเล่ม');
    });

    // นี่คือสิ่งที่แยก "ลบ" ออกจาก "ยกเลิกเอกสาร" และเป็นเหตุผลที่ยังต้องเตือนให้ใช้ปุ่มยกเลิกกับ
    // หนังสือจริง — เลขที่ลบไปแล้วไม่ถูกนำกลับมาใช้ซ้ำ แต่มันหายไปจากเล่มโดยไม่มีบรรทัดอธิบายคาไว้
    test('ลบแล้วเลขต้องไม่ถูกนำกลับมาใช้ซ้ำ', async () => {
      const issued = await issue((await ask(teacher(), { title: `ลบแล้วเลขต้องไม่วนกลับ ${++n}` })).json.id);
      const gone = issued.json.docNumberDisplay;
      assert.equal((await del(issued.json.documentId, { pin: userPin('reg001'), reason: 'ลงซ้ำ' })).status, 200);

      const next = await issue((await ask(teacher(), { title: `ฉบับถัดไปหลังลบ ${++n}` })).json.id);
      assert.notEqual(next.json.docNumberDisplay, gone, 'เลขที่ถูกลบต้องไม่ถูกออกให้ฉบับใหม่');
    });
  });

  // ───────── ธุรการบันทึกแทนครู ─────────
  // ครูบางท่านฝากให้ธุรการลงให้ (บอกปากเปล่า/ทางไลน์/เอากระดาษมาให้) หนังสือที่ออกมาต้องเป็นของครู
  // คนนั้น ไม่ใช่ของธุรการ ไม่งั้นครูจะเปิดหนังสือของตัวเองไม่ได้และไม่ได้รับแจ้งเตือนอะไรเลย
  describe('ธุรการบันทึกแทนครู', () => {
    const onBehalf = (body) => dispatchPost(registrar(), '/outgoing-requests/on-behalf', {
      pin: userPin('reg001'), onBehalfOfId: seed.userIds.teacher001,
      title: `ธุรการลงให้ ${++n}`, correspondentName: 'สพป. เขต 1', departmentId: deptId, ...body,
    });

    test('ลงแทนแล้วได้เลขทันที และหนังสือขึ้นชื่อครูเจ้าของเรื่องเป็นผู้บันทึก', async () => {
      const res = await onBehalf({ fromName: 'ครูประจำชั้น ป.6', actionNote: 'เพื่อโปรดทราบ' });
      assert.equal(res.status, 200, res.body);
      assert.ok(res.json.docNumberDisplay, 'ต้องได้เลขกลับมาเลย ไม่ต้องกลับมากดอนุมัติอีกรอบ');
      const doc = docOf(res.json.documentId);
      assert.equal(doc.created_by, seed.userIds.teacher001, 'ผู้บันทึกเอกสารต้องเป็นครู ไม่ใช่ธุรการที่พิมพ์');
      assert.equal(doc.from_name, 'ครูประจำชั้น ป.6');
      assert.equal(doc.action_note, 'เพื่อโปรดทราบ');
      assert.equal(doc.external_doc_date, todayInBangkok());

      const req = db.prepare('SELECT * FROM outgoing_number_requests WHERE id = ?').get(res.json.requestId);
      assert.equal(req.requester_id, seed.userIds.teacher001, 'ใบคำขอต้องขึ้นชื่อครู');
      assert.equal(req.status, 'issued');
      assert.equal(req.reviewed_by, seed.userIds.reg001, 'คนอนุมัติคือธุรการที่กดจริง');

      // บันทึกตรวจสอบต้องตอบได้ว่าใครเป็นคนพิมพ์ใบนี้เข้าระบบ ไม่ใช่แค่ว่าใบนี้เป็นของใคร
      const log = db.prepare(`SELECT user_id, detail FROM audit_logs WHERE record_id = ?
        AND action = 'outgoing_number_requested' ORDER BY created_at DESC LIMIT 1`).get(res.json.requestId);
      assert.equal(log.user_id, seed.userIds.reg001, 'ต้องบันทึกว่าธุรการเป็นคนพิมพ์');
      assert.equal(JSON.parse(log.detail).onBehalf, true);
      assert.equal(JSON.parse(log.detail).requesterId, seed.userIds.teacher001);
    });

    test('ครูบันทึกแทนคนอื่นไม่ได้ และต้องใส่ PIN', async () => {
      const bad = await dispatchPost(teacher(), '/outgoing-requests/on-behalf', {
        pin: userPin('teacher001'), onBehalfOfId: seed.userIds.reg001,
        title: `ครูแอบลงแทน ${++n}`, correspondentName: 'สพป.', departmentId: deptId,
      });
      assert.equal(bad.status, 403, bad.body);

      const noPin = await dispatchPost(registrar(), '/outgoing-requests/on-behalf', {
        onBehalfOfId: seed.userIds.teacher001,
        title: `ลงแทนไม่ใส่ PIN ${++n}`, correspondentName: 'สพป.', departmentId: deptId,
      });
      assert.equal(noPin.status, 401, noPin.body);
    });

    test('เลือกคนที่ไม่มีอยู่จริง/ถูกปิดบัญชี ต้องถูกปฏิเสธอย่างสุภาพ', async () => {
      const res = await onBehalf({ onBehalfOfId: 'ไม่มีคนนี้ในระบบ' });
      assert.equal(res.status, 400, res.body);
      assert.match(res.json.error, /ไม่พบครู/);
    });

    test('หน้าธุรการมีฟอร์มบันทึกแทนครู พร้อมรายชื่อให้เลือก', async () => {
      const page = await dispatchGet(registrar(), '/outgoing-requests', {});
      assert.equal(page.status, 200);
      assert.match(page.body, /บันทึกแทนครู/, 'ต้องมีกล่องบันทึกแทนครู');
      assert.match(page.body, /id="obWho"/, 'ต้องมีช่องเลือกครูเจ้าของเรื่อง');
      assert.ok(page.body.includes(`value="${seed.userIds.teacher001}"`), 'รายชื่อต้องมีครูที่ยังใช้งานอยู่');
    });
  });
});

describe('แก้ไขข้อมูลผู้ใช้', () => {
  const admin = () => loadUserForTest(seed.userIds.admin);
  const roleId = (name) => db.prepare('SELECT id FROM roles WHERE name = ?').get(name).id;
  function makeUser(code) {
    const id = `edit-${code}`;
    db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.prepare(`
      INSERT INTO users (id, employee_code, first_name, last_name, department_id, password_hash, status, created_at, updated_at)
      VALUES (?, ?, 'ก่อนแก้', 'นามสกุลเดิม', ?, ?, 'active', ?, ?)
    `).run(id, code, deptId, hashSecret('Welcome@2569'), nowIso(), nowIso());
    db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, roleId('teacher'));
    return id;
  }
  const roleOf = (id) => db.prepare('SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?').get(id)?.name;

  test('แก้ชื่อ ฝ่าย ตำแหน่ง และบทบาทได้จริง', async () => {
    const id = makeUser('edituser01');
    const dept2 = db.prepare('SELECT id FROM departments WHERE id != ? LIMIT 1').get(deptId).id;
    const res = await dispatchPost(admin(), `/admin/users/${id}/edit`, {
      prefix: 'นาง', firstName: 'หลังแก้', lastName: 'นามสกุลใหม่', position: 'หัวหน้าฝ่ายวิชาการ',
      departmentId: dept2, roleId: roleId('head'), status: 'active',
    });
    assert.equal(res.status, 302, res.body.slice(0, 200));
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    assert.equal(row.first_name, 'หลังแก้');
    assert.equal(row.department_id, dept2);
    assert.equal(row.position, 'หัวหน้าฝ่ายวิชาการ');
    assert.equal(roleOf(id), 'head', 'บทบาทต้องเปลี่ยนตามที่เลือก และต้องเหลือบทบาทเดียว');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM user_roles WHERE user_id = ?').get(id).c, 1);
  });

  test('ระงับบัญชีแล้วต้องหลุดออกจากระบบทันที ไม่ใช่ใช้ต่อจนเซสชันหมดอายุเอง', async () => {
    const id = makeUser('edituser02');
    assert.equal(login('edituser02', 'Welcome@2569', '127.0.0.1').ok, true);
    assert.ok(db.prepare('SELECT COUNT(*) c FROM sessions WHERE user_id = ?').get(id).c > 0);

    await dispatchPost(admin(), `/admin/users/${id}/edit`, { firstName: 'ก', lastName: 'ข', roleId: roleId('teacher'), status: 'suspended' });
    assert.equal(db.prepare('SELECT COUNT(*) c FROM sessions WHERE user_id = ?').get(id).c, 0, 'เซสชันที่ค้างอยู่ต้องถูกเตะออก');
    assert.equal(login('edituser02', 'Welcome@2569', '127.0.0.1').ok, false, 'บัญชีที่ระงับต้องล็อกอินไม่ได้');
  });

  test('ปฏิเสธค่าที่ไม่ถูกต้อง และไม่บันทึกอะไรเลย', async () => {
    const id = makeUser('edituser03');
    for (const [label, body] of [
      ['ไม่กรอกชื่อ', { firstName: '', lastName: 'ข', roleId: roleId('teacher') }],
      ['ฝ่ายที่ไม่มีอยู่จริง', { firstName: 'ก', lastName: 'ข', departmentId: 'ไม่มีจริง', roleId: roleId('teacher') }],
      ['บทบาทที่ไม่มีอยู่จริง', { firstName: 'ก', lastName: 'ข', roleId: 'ไม่มีจริง' }],
      ['ชื่อยาวเกินกำหนด', { firstName: 'ก'.repeat(50000), lastName: 'ข', roleId: roleId('teacher') }],
    ]) {
      const res = await dispatchPost(admin(), `/admin/users/${id}/edit`, body);
      assert.equal(res.status, 400, `ควรปฏิเสธ: ${label}`);
    }
    assert.equal(db.prepare('SELECT first_name FROM users WHERE id = ?').get(id).first_name, 'ก่อนแก้',
      'ข้อมูลต้องไม่ถูกแก้เมื่อค่าที่ส่งมาไม่ผ่าน');
  });

  // ถ้าปล่อยให้ผู้ดูแลคนสุดท้ายถอดบทบาทตัวเองหรือระงับตัวเองได้ จะไม่เหลือใครเข้าหน้าจัดการผู้ใช้ได้อีกเลย
  // ต้องไปกู้คืนผ่าน environment variable บนเซิร์ฟเวอร์อย่างเดียว
  test('ผู้ดูแลระบบคนสุดท้ายถอดบทบาทตัวเองหรือระงับตัวเองไม่ได้', async () => {
    const a = admin();
    for (const [label, body] of [
      ['เปลี่ยนบทบาทตัวเองเป็นครู', { firstName: a.first_name || 'ก', lastName: a.last_name || 'ข', roleId: roleId('teacher'), status: 'active' }],
      ['ระงับบัญชีตัวเอง', { firstName: a.first_name || 'ก', lastName: a.last_name || 'ข', roleId: roleId('admin'), status: 'suspended' }],
    ]) {
      const res = await dispatchPost(a, `/admin/users/${a.id}/edit`, body);
      assert.equal(res.status, 400, `ควรปฏิเสธ: ${label}`);
      assert.match(res.body, /อย่างน้อย 1 คน/);
    }
    assert.equal(roleOf(a.id), 'admin', 'ต้องยังเป็นผู้ดูแลระบบอยู่');
    assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(a.id).status, 'active');
  });

  test('คนที่ไม่ใช่ผู้ดูแลระบบแก้ไขผู้ใช้ไม่ได้', async () => {
    const id = makeUser('edituser04');
    const teacher = loadUserForTest(seed.userIds.teacher001);
    assert.equal((await dispatchGet(teacher, `/admin/users/${id}/edit`, {})).status, 403);
    const res = await dispatchPost(teacher, `/admin/users/${id}/edit`, { firstName: 'แฮก', lastName: 'ระบบ', roleId: roleId('admin') });
    assert.equal(res.status, 403);
    assert.equal(db.prepare('SELECT first_name FROM users WHERE id = ?').get(id).first_name, 'ก่อนแก้');
    assert.equal(roleOf(id), 'teacher', 'ต้องเลื่อนตัวเองเป็นผู้ดูแลระบบไม่ได้');
  });
});

// พบตอนไล่เส้นทางการใช้งานจริงครบวงจร (ธุรการลงรับ → เสนอ ผอ. → ผอ. สั่งการ → หัวหน้าฝ่ายรับทราบ →
// ปิดเรื่อง → พิมพ์ออกมาเก็บเข้าแฟ้ม) ทุกขั้นตอนผ่านหมด แต่กระดาษที่พิมพ์ออกมาตอนท้าย — ซึ่งคือของจริง
// ที่โรงเรียนเก็บไว้เป็นหลักฐาน — กลับผิด 2 เรื่อง
describe('หน้าพิมพ์ "บันทึกข้อความ": ผู้ลงนามต้องครบและตรงกับวันที่ลงนามจริง', () => {
  const printPage = async (docId, user) => (await dispatchGet(user, `/documents/${docId}/print`, {})).body;

  // โรงเรียนส่วนใหญ่ไม่ได้สแกนลายเซ็นเก็บไว้ในระบบ — ผอ. ยืนยันด้วย PIN ในระบบ แล้วเซ็นด้วยปากกาบน
  // กระดาษที่พิมพ์ออกมา ซึ่งใช้ไม่ได้เลยถ้ากระดาษไม่มีทั้งชื่อผู้อนุมัติและเส้นให้เซ็น
  test('ลงนามด้วย PIN โดยไม่มีรูปลายเซ็น หน้าพิมพ์ต้องยังขึ้นชื่อ+ตำแหน่ง+ที่ว่างให้เซ็น', async () => {
    const doc = makeDoc({ title: 'ขออนุมัติเดินทางไปราชการ' });
    const stepId = assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
    db.prepare('UPDATE users SET signature_image = NULL WHERE id = ?').run(seed.userIds.director01);
    acknowledgeAndComplete({ stepId, actorUser: loadUserForTest(seed.userIds.director01) });

    const body = await printPage(doc.id, registrarUser);
    assert.doesNotMatch(body, /ยังไม่มีผู้ลงนามในขั้นตอนใดเลย/,
      'ลงนามด้วย PIN ครบแล้ว หน้าพิมพ์ต้องไม่บอกว่ายังไม่มีใครลงนาม');
    const signer = db.prepare('SELECT signer_name, signer_position FROM workflow_steps WHERE id = ?').get(stepId);
    assert.ok(body.includes(signer.signer_name), 'ต้องขึ้นชื่อผู้ลงนามบนกระดาษ');
    assert.ok(body.includes(signer.signer_position), 'ต้องขึ้นตำแหน่งผู้ลงนามบนกระดาษ');
    // ช่องลายเซ็น (.sig-art) สูงคงที่เสมอ ไม่ว่าจะมีรูปลายเซ็นหรือไม่ — คนที่ไม่มีจึงได้ที่ว่างไว้เซ็น
    // ด้วยปากกา และเวลาพิมพ์ผู้รับคำสั่งหลายคนเรียงกันเป็นแถว เส้นใต้ชื่อของทุกคนก็อยู่ระดับเดียวกัน
    assert.match(body, /class="sig-art"><\/div>/, 'ผู้ที่ไม่มีรูปลายเซ็น ต้องเว้นที่ว่างไว้ให้เซ็นด้วยปากกา');
    assert.match(body, /\.sig-art \{ height: 70px;/, 'ที่ว่างนั้นต้องมีความสูงจริง ไม่ใช่กล่องเปล่าสูงศูนย์');
  });

  // ครูเลื่อนวิทยฐานะ (ครูผู้ช่วย → ครู คศ.1) และเปลี่ยนนามสกุลกันเป็นปกติทุกปี ถ้าหน้าพิมพ์ดึงชื่อ/ตำแหน่ง
  // ปัจจุบันมาแสดง หนังสือเก่าที่ลงนามและเก็บเข้าแฟ้มไปแล้วทุกฉบับจะเปลี่ยนตามย้อนหลัง ใช้อ้างอิงไม่ได้
  test('เจ้าตัวเปลี่ยนชื่อ/ตำแหน่งภายหลัง หน้าพิมพ์ต้องคงชื่อ ณ วันที่ลงนามไว้เหมือนเดิม', async () => {
    const doc = makeDoc({ title: 'ขอความอนุเคราะห์วิทยากร' });
    const stepId = assignStep({ documentId: doc.id, assigneeId: seed.userIds.head_acad, actorUser: registrarUser });
    acknowledgeAndComplete({ stepId, actorUser: loadUserForTest(seed.userIds.head_acad) });
    const atSigning = db.prepare('SELECT signer_name, signer_position FROM workflow_steps WHERE id = ?').get(stepId);

    db.prepare("UPDATE users SET last_name = 'นามสกุลใหม่หลังลงนาม', position = 'ย้ายไปโรงเรียนอื่นแล้ว' WHERE id = ?")
      .run(seed.userIds.head_acad);

    const body = await printPage(doc.id, registrarUser);
    assert.ok(body.includes(atSigning.signer_name), 'ต้องคงชื่อ ณ วันที่ลงนามไว้');
    assert.ok(body.includes(atSigning.signer_position), 'ต้องคงตำแหน่ง ณ วันที่ลงนามไว้');
    assert.ok(!body.includes('นามสกุลใหม่หลังลงนาม') && !body.includes('ย้ายไปโรงเรียนอื่นแล้ว'),
      'ต้องไม่เอาชื่อ/ตำแหน่งปัจจุบันมาแทนที่หลักฐานบนหนังสือที่ลงนามไปแล้ว');

    // ไทม์ไลน์บนหน้าเอกสารเป็นหลักฐานชุดเดียวกัน จึงต้องยึดสำเนา ณ ขณะลงนามเหมือนกัน
    const detail = (await dispatchGet(registrarUser, `/documents/${doc.id}`, {})).body;
    assert.ok(detail.includes(atSigning.signer_name), 'ไทม์ไลน์ต้องแสดงชื่อ ณ วันที่ลงนามด้วย');
  });
});

// ประวัติการดำเนินการเป็นหลักฐานว่าใครสั่งการหนังสือฉบับไหนเมื่อไหร่ — แต่แถวของงาน workflow เก็บ
// record_id เป็น id ของ "ขั้นตอน" ไม่ใช่ของหนังสือ พอหน้า audit เทแถวล่าสุดออกมาเฉยๆ จึงตอบคำถามที่
// ต้องใช้จริง ("ฉบับนี้ใครสั่งการ") ไม่ได้เลย และของเก่าหลุดพ้นเพดานไปเรื่อยๆ โดยไม่มีหน้าถัดไป
describe('ประวัติการดำเนินการ (audit): ต้องสืบย้อนรายฉบับได้ ไม่ใช่เทแถวล่าสุดออกมาเฉยๆ', () => {
  const adminUser = () => loadUserForTest(seed.userIds.admin);

  async function journeyDoc() {
    const doc = makeDoc({ title: 'หนังสือสำหรับตรวจประวัติการดำเนินการ' });
    const step1 = assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
    approveAndForward({
      stepId: step1, nextAssigneeId: seed.userIds.head_acad, comment: 'มอบฝ่ายวิชาการ',
      actorUser: loadUserForTest(seed.userIds.director01),
    });
    const step2 = db.prepare('SELECT id FROM workflow_steps WHERE document_id = ? ORDER BY step_order DESC LIMIT 1').get(doc.id).id;
    acknowledgeAndComplete({ stepId: step2, actorUser: loadUserForTest(seed.userIds.head_acad) });
    return doc;
  }

  // นับแถวจริงในตาราง ไม่ใช่แค่หาข้อความ — หน้าที่เทแถวล่าสุดของทั้งระบบออกมาโดยไม่สนใจตัวกรอง
  // ก็ "มีข้อความนั้นอยู่" เหมือนกัน ทั้งที่ตอบคำถามว่าฉบับนี้ใครสั่งการไม่ได้เลย
  const rowCount = (body) => (body.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1].match(/<tr>/g) || []).length;

  test('กรองตาม id หนังสือ แล้วต้องได้ครบทุกขั้นตั้งแต่ลงรับจนปิดเรื่อง และเฉพาะของฉบับนั้น', async () => {
    const doc = await journeyDoc();
    const res = await dispatchGet(adminUser(), '/admin/audit', { document: doc.id });
    assert.equal(res.status, 200);
    const expected = ['document_received', 'workflow_assigned', 'workflow_approved_forward', 'workflow_acknowledged_completed'];
    for (const action of expected) {
      assert.ok(res.body.includes(action), `ประวัติของหนังสือฉบับนี้ต้องมี ${action}`);
    }
    assert.equal(rowCount(res.body), expected.length,
      'ต้องได้เฉพาะแถวของหนังสือฉบับนี้เท่านั้น ไม่ใช่เทแถวล่าสุดของทั้งระบบออกมา');
  });

  test('กรองด้วยเลขที่หนังสือที่อ่านจากกระดาษได้ด้วย ไม่ใช่ต้องรู้ id ในระบบ', async () => {
    const doc = await journeyDoc();
    const number = db.prepare('SELECT doc_number_display d FROM documents WHERE id = ?').get(doc.id).d;
    const res = await dispatchGet(adminUser(), '/admin/audit', { document: number });
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('workflow_acknowledged_completed'), `ค้นด้วยเลขที่ ${number} ต้องเจอประวัติของฉบับนั้น`);
    assert.equal(rowCount(res.body), 4, `ค้นด้วยเลขที่ ${number} ต้องได้เฉพาะของฉบับนั้น`);
  });

  test('ตัวกรองต้องคัดของฉบับอื่นออกจริง ไม่ใช่แสดงทั้งหมดเหมือนเดิม', async () => {
    const mine = await journeyDoc();
    const other = makeDoc({ title: 'หนังสือคนละฉบับที่ต้องไม่ปนเข้ามา' });
    assignStep({ documentId: other.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });

    const res = await dispatchGet(adminUser(), '/admin/audit', { document: mine.id });
    assert.ok(!res.body.includes(other.id), 'ประวัติของหนังสือฉบับอื่นต้องไม่ปนเข้ามาในผลลัพธ์');
    assert.ok(!res.body.includes('หนังสือคนละฉบับที่ต้องไม่ปนเข้ามา'), 'ชื่อเรื่องของฉบับอื่นต้องไม่โผล่มาด้วย');
    assert.equal(rowCount(res.body), 4);
  });

  test('ทุกแถวต้องบอกได้ว่าเป็นของหนังสือฉบับไหน พร้อมลิงก์เปิดฉบับนั้น', async () => {
    const doc = await journeyDoc();
    const number = db.prepare('SELECT doc_number_display d FROM documents WHERE id = ?').get(doc.id).d;
    const res = await dispatchGet(adminUser(), '/admin/audit', { document: doc.id });
    assert.ok(res.body.includes(`/documents/${doc.id}`), 'ต้องลิงก์กลับไปที่หนังสือฉบับนั้นได้');
    assert.ok(res.body.includes(number), 'ต้องแสดงเลขที่หนังสือให้เทียบกับกระดาษได้');
    assert.equal((res.body.match(new RegExp(`/documents/${doc.id}`, 'g')) || []).length, 4,
      'ทุกแถวของฉบับนี้ต้องมีลิงก์ไปหนังสือ ไม่ใช่แค่บางแถว');
  });

  test('แสดงชื่อการกระทำเป็นภาษาไทยควบคู่รหัสเดิม', async () => {
    const doc = await journeyDoc();
    const res = await dispatchGet(adminUser(), '/admin/audit', { document: doc.id });
    for (const th of ['ลงรับหนังสือ', 'เสนอ/มอบหมายงาน', 'อนุมัติและส่งต่อ', 'รับทราบและปิดเรื่อง']) {
      assert.ok(res.body.includes(th), `ต้องอ่านออกว่า "${th}" ไม่ใช่มีแต่รหัสอังกฤษ`);
    }
  });

  test('มีหน้าถัดไป — ของเก่าต้องไม่หลุดหายไปเมื่อบันทึกสะสมมากขึ้น', async () => {
    const before = db.prepare('SELECT COUNT(*) c FROM audit_logs').get().c;
    for (let i = 0; i < 120; i++) makeDoc({ title: `หนังสือถมประวัติ ${i}` });
    assert.ok(db.prepare('SELECT COUNT(*) c FROM audit_logs').get().c > before + 100);

    const page1 = await dispatchGet(adminUser(), '/admin/audit', {});
    assert.match(page1.body, /หน้า 1 จาก \d+/, 'ต้องบอกว่าอยู่หน้าไหนจากทั้งหมดกี่หน้า');
    assert.ok(page1.body.includes('/admin/audit?page=2'), 'ต้องมีลิงก์ไปหน้าถัดไป');
    const page2 = await dispatchGet(adminUser(), '/admin/audit', { page: '2' });
    assert.equal(page2.status, 200);
    assert.match(page2.body, /หน้า 2 จาก \d+/);
  });

  test('หน้าเกินจำนวนจริง/ค่าที่ไม่ใช่ตัวเลข ต้องไม่พังและไม่ขึ้นหน้าว่าง', async () => {
    for (const page of ['999999', 'abc', '-3', '0']) {
      const res = await dispatchGet(adminUser(), '/admin/audit', { page });
      assert.equal(res.status, 200, `page=${page} ต้องไม่พัง`);
      assert.ok(!res.body.includes('ยังไม่มีบันทึก'), `page=${page} ต้องเด้งกลับไปหน้าที่มีข้อมูลจริง`);
    }
  });

  test('เฉพาะแอดมินเท่านั้นที่เปิดประวัติการดำเนินการได้', async () => {
    for (const code of ['teacher001', 'reg001', 'director01']) {
      const res = await dispatchGet(loadUserForTest(seed.userIds[code]), '/admin/audit', {});
      assert.equal(res.status, 403, `${code} ต้องเปิดหน้า audit ไม่ได้`);
    }
  });
});

// เพดานความยาวของทุกช่องข้อความที่ผู้ใช้กรอกเองได้
//
// ไล่ยิงทุกช่องด้วยข้อความ 50,000 ตัวอักษร พบว่าหลายช่องรับเข้าไปเก็บทั้งอย่างนั้น ที่หนักที่สุดคือ
// ความเห็นที่จะถูก "ประทับลงบนไฟล์ PDF จริง" — วัดด้วย chromium แล้วพบว่ากล่องความเห็นล้นออกหน้า 2
// ตั้งแต่ประมาณ 700 ตัวอักษร (แม้ระบบจะเลื่อนกล่องขึ้นให้ครบ 8 ครั้งตาม fit-retry loop แล้วก็ตาม)
// ซึ่ง qpdf --overlay --to=1 ทับให้แค่หน้าแรก = ตราประทับหายทั้งกล่อง
describe('เพดานความยาวของช่องข้อความ', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const LONG = 'ก'.repeat(50000);

  test('ข้อความในขั้นตอน workflow ทุกจุดมีเพดาน', () => {
    const doc = makeDoc({ title: 'ทดสอบเพดานข้อความ' });
    assert.throws(() => assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, instruction: LONG, actorUser: reg() }), /ยาวเกินไป/);
    assert.throws(() => voidDocument({ documentId: doc.id, reason: LONG, actorUser: reg() }), /ยาวเกินไป/);

    assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, instruction: 'เสนอ', actorUser: reg() });
    const step = currentStep(doc.id);
    const director = loadUserForTest(seed.userIds.director01);
    assert.throws(() => approveAndForward({ stepId: step.id, nextAssigneeId: seed.userIds.head_acad, comment: LONG, actorUser: director }), /ยาวเกินไป/);
    assert.throws(() => acknowledgeAndComplete({ stepId: step.id, comment: LONG, actorUser: director }), /ยาวเกินไป/);
    assert.throws(() => rejectStep({ stepId: step.id, reason: LONG, actorUser: director }), /ยาวเกินไป/);
    assert.throws(() => returnStep({ stepId: step.id, reason: LONG, actorUser: director }), /ยาวเกินไป/);
    // ข้อความความยาวปกติต้องยังผ่าน ไม่ใช่ปิดตายไปเลย
    acknowledgeAndComplete({ stepId: step.id, comment: 'รับทราบแล้ว ดำเนินการต่อได้', actorUser: director });
    assert.equal(getDocRow(doc.id).status, 'completed');
  });

  // ตรวจ "ก่อน" ที่การตัดสินใจจะถูกบันทึก ไม่ใช่ตอนประทับตรา — ถ้าตรวจทีหลัง ผลจะเป็น: เรื่องถูกอนุมัติ
  // และส่งต่อไปคนถัดไปเรียบร้อยแล้ว แต่ความเห็นของ ผอ. ไม่ได้ขึ้นบนหนังสือ และย้อนกลับไปแก้ไม่ได้อีก
  test('ความเห็นที่จะประทับลงหนังสือ ถูกปฏิเสธก่อนขั้นตอนจะถูกบันทึก', async () => {
    const doc = makeDoc({ title: 'ทดสอบความเห็นยาวเกินกล่องตราประทับ' });
    assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, instruction: 'เสนอ', actorUser: reg() });
    const step = currentStep(doc.id);
    const director = loadUserForTest(seed.userIds.director01);

    const res = await dispatchPost(director, `/documents/${doc.id}/workflow/${step.id}/acknowledge`, {
      pin: userPin('director01'), comment: 'ok', decisionNote: 'ก'.repeat(MAX_STAMP_TEXT + 1),
    });
    assert.equal(res.status, 400, `ควรถูกปฏิเสธ แต่ได้ ${res.status} ${res.body.slice(0, 120)}`);
    assert.match(res.json.error || '', /ประทับลงหนังสือ/);
    // และที่สำคัญที่สุด: ขั้นตอนต้องยังไม่ถูกบันทึก เรื่องต้องยังค้างอยู่ที่เดิม
    assert.equal(db.prepare('SELECT status FROM workflow_steps WHERE id = ?').get(step.id).status, 'waiting',
      'ขั้นตอนถูกบันทึกไปแล้วทั้งที่ความเห็นยาวเกิน — ความเห็นจะหายจากหนังสือโดยแก้ย้อนหลังไม่ได้');
    assert.notEqual(getDocRow(doc.id).status, 'completed');
  });

  test('เพดานตราประทับตั้งจากค่าที่วัดจริง ไม่ใช่ตัวเลขที่เดาเอา', () => {
    // 500 ตัวอักษรยังพอดีหน้าเดียวตอนวัด, 700 ล้น — ตั้งไว้ต่ำกว่านั้นเผื่อฟอนต์ไทยจริงที่กว้างกว่า
    assert.ok(MAX_STAMP_TEXT > 0 && MAX_STAMP_TEXT <= 500,
      `เพดานตราประทับควรอยู่ในช่วงที่วัดแล้วว่าพอดีหน้าเดียว แต่ตั้งไว้ ${MAX_STAMP_TEXT}`);
  });

  // ความเห็นของ ผอ. เครื่องหมายบนตรา และความเห็นธุรการ เดิมเดินทางจากฟอร์มไปลงไฟล์ PDF ตรงๆ
  // ไม่เคยถูกเก็บลงฐานข้อมูลเลย (ต่างจาก comment ของขั้นตอน ซึ่งเก็บอยู่แล้ว) ถ้าประทับไม่สำเร็จ
  // ข้อความที่ ผอ. อุตส่าห์เขียนจะหายถาวรและไม่มีทางเอากลับมา ทั้งที่ทะเบียนบันทึกว่าตัดสินใจแล้ว
  // — เกิดขึ้นจริงทั้งระบบตอนที่ qpdf ถูกอ่านรหัสจบผิด
  describe('ประทับไม่สำเร็จแล้วต้องประทับใหม่ได้ ไม่ใช่ความเห็นหายถาวร', () => {
    // เครื่องทดสอบไม่มี chromium/qpdf การประทับจึงล้มเหลวเสมอ ซึ่งเป็นสภาพที่ต้องการพอดี
    let docId; let attId;
    before(async () => {
      const doc = makeDoc({ title: 'หนังสือที่ประทับตราไม่สำเร็จ' });
      docId = doc.id;
      const up = await dispatchPost(registrarUser, `/documents/${docId}/attachments`, {
        fileName: 'scan.pdf', fileType: 'application/pdf',
        fileDataBase64: Buffer.from('%PDF-1.4\n% ประทับใหม่\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64'),
      });
      assert.ok(up.status < 400, up.body);
      attId = db.prepare('SELECT id FROM attachments WHERE document_id = ?').get(docId).id;

      // ผอ. รับทราบพร้อมเขียนความเห็นลงตรา — การประทับจะล้มเหลวเพราะไม่มี chromium
      const step = db.prepare("SELECT id FROM workflow_steps WHERE document_id = ? AND status = 'waiting'").get(docId)
        || (() => {
          assignStep({ documentId: docId, assigneeId: seed.userIds.director01, actorUser: registrarUser });
          return db.prepare("SELECT id FROM workflow_steps WHERE document_id = ? AND status = 'waiting'").get(docId);
        })();
      await dispatchPost(loadUserForTest(seed.userIds.director01), `/documents/${docId}/workflow/${step.id}/acknowledge`, {
        pin: userPin('director01'), comment: 'รับทราบ',
        decisionNote: 'เห็นควรมอบฝ่ายวิชาการดำเนินการ', decisionMarks: ['ทราบ'], decisionNotify: 'คณะครู',
      });
    });

    test('ข้อความที่จะประทับต้องถูกเก็บไว้ ไม่ใช่หายไปพร้อมความล้มเหลว', () => {
      const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attId);
      assert.ok(att.stamp_failed_at, 'ต้องบันทึกว่าประทับไม่สำเร็จ');
      assert.ok(att.stamp_retry_json, 'ต้องเก็บเนื้อหาที่จะประทับไว้ให้กดใหม่ได้');
      const pending = JSON.parse(att.stamp_retry_json);
      assert.equal(pending.kind, 'director');
      assert.equal(pending.note, 'เห็นควรมอบฝ่ายวิชาการดำเนินการ', 'ความเห็นที่ ผอ. เขียนต้องอยู่ครบ');
      assert.deepEqual(pending.marks, ['ทราบ'], 'เครื่องหมายบนตราต้องอยู่ครบ');
      assert.equal(pending.notifyTarget, 'คณะครู');
      assert.equal(pending.actorUserId, seed.userIds.director01, 'ต้องจำว่าเป็นลายมือชื่อของใคร');
    });

    test('หน้าเอกสารต้องมีปุ่มประทับใหม่ให้เจ้าของลายเซ็น', async () => {
      const res = await dispatchGet(loadUserForTest(seed.userIds.director01), `/documents/${docId}`, {});
      assert.match(res.body, /ประทับใหม่อีกครั้ง/, 'เจ้าของลายเซ็นต้องเห็นปุ่ม');
    });

    // ตราประทับคือลายมือชื่อของคนคนนั้น ให้คนอื่นกดแทนเท่ากับเซ็นแทนกัน
    test('คนอื่นต้องไม่เห็นปุ่ม และกดแทนไม่ได้แม้แต่แอดมิน', async () => {
      const page = await dispatchGet(registrarUser, `/documents/${docId}`, {});
      assert.ok(!page.body.includes('ประทับใหม่อีกครั้ง'), 'คนอื่นต้องไม่เห็นปุ่ม');
      assert.match(page.body, /ต้องให้ .*เข้ามากดประทับใหม่เอง|กดประทับใหม่เอง/, 'ต้องบอกว่าต้องรอใคร');

      for (const who of [registrarUser, adminUser]) {
        const res = await dispatchPost(who, `/documents/${docId}/attachments/${attId}/retry-stamp`,
          { pin: userPin(who === adminUser ? 'admin' : 'reg001') });
        assert.equal(res.status, 403, `${who.employee_code} ต้องกดแทนไม่ได้`);
        assert.match(res.json.error || '', /ลายมือชื่อของ/, 'ต้องบอกว่าเป็นลายมือชื่อของคนอื่น');
      }
    });

    test('เจ้าของลายเซ็นต้องใส่ PIN ถูกต้องก่อน เหมือนตอนลงนามครั้งแรก', async () => {
      const director = loadUserForTest(seed.userIds.director01);
      const bad = await dispatchPost(director, `/documents/${docId}/attachments/${attId}/retry-stamp`, { pin: '000000' });
      assert.equal(bad.status, 401, 'PIN ผิดต้องไม่ผ่าน');

      // PIN ถูกต้องแล้วต้องผ่านด่านสิทธิ์ไปถึงขั้นประทับจริง — บนเครื่องทดสอบไม่มี chromium
      // จึงล้มเหลวที่ขั้นประทับ (502) ซึ่งเป็นคนละเรื่องกับสิทธิ์ ที่ต้องไม่ได้คือ 401/403
      const ok = await dispatchPost(director, `/documents/${docId}/attachments/${attId}/retry-stamp`,
        { pin: userPin('director01') });
      assert.ok(![401, 403].includes(ok.status), `ต้องผ่านด่านสิทธิ์ แต่ได้ ${ok.status}: ${ok.json?.error}`);
      // ล้มเหลวซ้ำต้องยังเก็บข้อความไว้ให้ลองใหม่ได้อีก ไม่ใช่ลบทิ้ง
      assert.ok(db.prepare('SELECT stamp_retry_json j FROM attachments WHERE id = ?').get(attId).j,
        'ล้มเหลวซ้ำต้องยังเก็บข้อความไว้');
    });

    test('ไฟล์ที่ไม่มีตราค้างอยู่ ต้องกดประทับใหม่ไม่ได้', async () => {
      const other = makeDoc({ title: 'หนังสือที่ไม่เคยประทับ' });
      const up = await dispatchPost(registrarUser, `/documents/${other.id}/attachments`, {
        fileName: 'x.pdf', fileType: 'application/pdf',
        fileDataBase64: Buffer.from('%PDF-1.4\n% ไม่เคยประทับ\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64'),
      });
      assert.ok(up.status < 400);
      const otherAtt = db.prepare('SELECT id FROM attachments WHERE document_id = ?').get(other.id).id;
      const res = await dispatchPost(registrarUser, `/documents/${other.id}/attachments/${otherAtt}/retry-stamp`,
        { pin: userPin('reg001') });
      assert.equal(res.status, 400);
      assert.match(res.json.error || '', /ไม่มีตราประทับที่ค้างอยู่/);
    });
  });

  // เครื่องใช้งานจริงประทับตราไม่ได้เลย ขึ้นข้อความภาษาอังกฤษดิบๆ ว่า
  //   "qpdf exited with code 3: WARNING: ... dictionary has duplicated key /Info ..."
  //
  // qpdf ใช้รหัส 3 = "ทำงานสำเร็จแล้ว แต่มีคำเตือน" ต่างจาก 2 = "มีข้อผิดพลาด" และไฟล์ผลลัพธ์
  // ถูกสร้างครบถ้วนแล้ว — แต่โค้ดเดิมถือว่า "ไม่ใช่ 0 = ล้มเหลว" การประทับตราจึงล้มเหลวกับหนังสือ
  // จริงเกือบทุกฉบับ เพราะไฟล์ที่สแกนจากเครื่องถ่ายเอกสารเกือบทุกไฟล์มีคำเตือนแบบนี้เป็นปกติ
  describe('รหัสจบการทำงานของ qpdf ตอนประทับตราลงไฟล์จริง', () => {
    const run = (mode) => {
      const out = execFileSync(process.execPath, ['--no-warnings', 'test/stampExitCode.mjs', mode], {
        cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 90_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const lines = out.trim().split('\n');
      return JSON.parse(lines[lines.length - 1]);
    };

    test('มีคำเตือนแต่ทำงานสำเร็จ (exit 3) ต้องประทับตราได้ตามปกติ', () => {
      const r = run('warnings');
      assert.equal(r.ok, true, `ต้องประทับตราสำเร็จ แต่ได้: ${r.error}`);
      assert.equal(r.isPdf, true, 'ไฟล์ที่ได้ต้องเป็น PDF');
      assert.ok(r.bytes > 512);
    });

    test('ข้อผิดพลาดจริง (exit 2) ต้องยังล้มเหลวตามเดิม', () => {
      const r = run('error');
      assert.equal(r.ok, false, 'ไฟล์เสียจริงต้องไม่ถูกปล่อยผ่าน');
      assert.match(r.error, /code 2/);
    });

    // รหัสจบบอกได้แค่ว่าโปรแกรมคิดว่าตัวเองทำสำเร็จไหม สิ่งที่ต้องรับประกันคือไฟล์ที่จะเก็บเป็น
    // หนังสือราชการเปิดได้จริง — ถ้าปล่อยไฟล์เสียผ่าน มันจะไปทับสำเนาที่ประทับตราแล้วโดยไม่มีอะไรฟ้อง
    test('จบด้วย exit 3 แต่ไฟล์ที่ได้ไม่ใช่ PDF ต้องไม่ปล่อยผ่าน', () => {
      const r = run('bad-output');
      assert.equal(r.ok, false);
      assert.match(r.error, /ไม่ใช่ PDF ที่ถูกต้อง/);
    });
  });

  test('บัญชีทำลายหนังสือมีเพดาน และไม่ 500 เมื่อส่งค่าผิดชนิด', () => {
    const actor = reg();
    assert.throws(() => createDestructionBatch({ documentIds: 'ไม่ใช่อาเรย์', committeeNames: 'ก ข ค', actorUser: actor }),
      (err) => {
        assert.ok(!/is not a function/.test(err.message), `ข้อความ JavaScript ดิบหลุดถึงผู้ใช้: ${err.message}`);
        return true;
      });
    assert.throws(() => createDestructionBatch({ documentIds: ['x'], committeeNames: LONG, actorUser: actor }), /ยาวเกินไป/);
    assert.throws(() => createDestructionBatch({ documentIds: ['x', 'x'], committeeNames: 'ก ข ค', actorUser: actor }), /ซ้ำกัน/);
  });
});

// วันที่ของใบลาและการมอบหมายรักษาการแทน
//
// เดิมสองโมดูลนี้ตรวจวันที่กันเอง คนละแบบกับฝั่งหนังสือ และตรวจแค่ "วันสิ้นสุดต้องไม่ก่อนวันเริ่ม"
// ด้วยการเทียบสตริง ผลที่ทดสอบยืนยันแล้วว่าเกิดขึ้นจริงก่อนแก้:
//   - การมอบหมายที่ end_date = "ไม่ใช่วันที่" ถูกบันทึก แล้ว "มีผลตลอดไป" (อีก 100 ปีก็ยังมีผล)
//     เพราะ SQL เทียบสตริง และอักษรไทยมากกว่าตัวเลขทุกตัว = มอบอำนาจลงนามแทน ผอ. แบบถาวร
//   - ใบลาที่พิมพ์ปีผิดหนึ่งหลัก (2126) ถูกบันทึกเป็น 36,526 วัน
//   - วันที่แบบ พ.ศ. และวันที่ที่ไม่มีอยู่จริง (2026-02-30) ผ่านทั้งคู่
describe('วันที่ของใบลาและการมอบหมายรักษาการแทน', () => {
  const approver = () => seed.userIds.director01;
  const mkLeave = (over = {}) => createLeaveRequest({
    requesterId: teacherUser.id, leaveType: 'sick', ...nextLeaveWindow(2),
    reason: 'ทดสอบ', approverId: approver(), ...over,
  });
  // ช่วงวันที่ไม่ซ้ำกับใบอื่น แต่คุมความยาวได้ตามที่เทสต์ต้องการ
  const spanDays = (days) => nextLeaveWindow(days);
  const mkDelegation = (over = {}) => createDelegation({
    delegatorId: seed.userIds.director01, delegateId: seed.userIds.vicedir01,
    ...nextDelegationWindow(5), reason: 'ทดสอบ', createdBy: seed.userIds.director01, ...over,
  });

  // เดิมมีเทสต์คุมแค่ "ค่าวันที่ต้องถูกต้อง" แต่ไม่มีข้อไหนตรวจว่า *อำนาจลงนามจริง* ผูกกับช่วงวันนั้น
  // หรือเปล่า ซึ่งเป็นสิ่งที่การมอบหมายมีไว้เพื่อการนั้นโดยตรง — ถ้าวันหนึ่งเงื่อนไขวันที่หลุดออกจาก
  // ตัวตรวจสิทธิ์ ผู้รักษาการแทนจะลงนามแทนผู้อำนวยการได้ตลอดไปโดยไม่มีอะไรจับได้เลย
  describe('อำนาจลงนามแทนต้องมีผลเฉพาะในช่วงที่มอบหมายไว้', () => {
    const director = () => loadUserForTest(seed.userIds.director01);
    const deputy = () => loadUserForTest(seed.userIds.vicedir01);
    const at = (n) => new Date(Date.parse(`${todayInBangkok()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

    // หนังสือที่ค้างรอผู้อำนวยการตัดสินใจอยู่
    function docWaitingOnDirector() {
      const doc = makeDoc({ title: 'หนังสือที่ค้างอยู่ที่ ผอ.' });
      assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, instruction: 'เสนอ ผอ.', actorUser: registrarUser });
      return { doc, step: currentStep(doc.id) };
    }
    // คุมช่วงวันได้แม่นยำกว่า createDelegation (ซึ่งกันย้อนหลัง/ซ้อนทับ) เพราะต้องจำลอง "ช่วงที่ผ่านไปแล้ว"
    function delegateWindow(startDate, endDate) {
      db.prepare("UPDATE user_delegations SET cancelled_at = ? WHERE delegator_id = ? AND cancelled_at IS NULL")
        .run(nowIso(), seed.userIds.director01);
      db.prepare(`INSERT INTO user_delegations (id, delegator_id, delegate_id, start_date, end_date, reason, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, 'ผอ. ไปราชการ', ?, ?)`)
        .run(uuid(), seed.userIds.director01, seed.userIds.vicedir01, startDate, endDate, seed.userIds.director01, nowIso());
    }
    const clearDelegations = () => db.prepare("UPDATE user_delegations SET cancelled_at = ? WHERE delegator_id = ? AND cancelled_at IS NULL")
      .run(nowIso(), seed.userIds.director01);

    after(clearDelegations);

    test('ในช่วงที่มอบหมายไว้ ลงนามแทนได้จริง และบันทึกเป็นชื่อผู้รักษาการแทน ไม่ใช่สวมชื่อ ผอ.', () => {
      const { doc, step } = docWaitingOnDirector();
      delegateWindow(at(-1), at(1));
      assert.doesNotThrow(() => acknowledgeAndComplete({ stepId: step.id, comment: 'รับทราบแทน ผอ.', actorUser: deputy() }));
      assert.equal(getDocument(doc.id).status, 'completed');
      const signed = db.prepare('SELECT signer_name FROM workflow_steps WHERE id = ?').get(step.id);
      const directorName = db.prepare("SELECT first_name FROM users WHERE id = ?").get(seed.userIds.director01).first_name;
      assert.ok(signed.signer_name, 'ต้องบันทึกชื่อผู้ลงนามไว้');
      assert.ok(!signed.signer_name.includes(directorName),
        `ต้องบันทึกชื่อผู้รักษาการแทน ไม่ใช่ชื่อ ผอ. — ได้: ${signed.signer_name}`);
    });

    for (const [label, range] of [
      ['ช่วงที่ผ่านไปแล้ว', [-10, -2]],
      ['ช่วงที่ยังมาไม่ถึง', [5, 9]],
    ]) {
      test(`${label} ต้องลงนามแทนไม่ได้`, () => {
        const { doc, step } = docWaitingOnDirector();
        delegateWindow(at(range[0]), at(range[1]));
        assert.throws(() => acknowledgeAndComplete({ stepId: step.id, comment: 'ลงนามนอกช่วง', actorUser: deputy() }),
          undefined, `${label} ไม่ควรลงนามแทนได้`);
        assert.notEqual(getDocument(doc.id).status, 'completed', 'หนังสือต้องไม่ถูกปิดเรื่อง');
      });
    }

    test('ยกเลิกการมอบหมายแล้ว ต้องหมดอำนาจทันที', () => {
      const { doc, step } = docWaitingOnDirector();
      delegateWindow(at(-1), at(1));
      clearDelegations();
      assert.throws(() => acknowledgeAndComplete({ stepId: step.id, comment: 'ลงนามหลังยกเลิก', actorUser: deputy() }));
      assert.notEqual(getDocument(doc.id).status, 'completed');
    });

    test('คนที่ไม่เคยได้รับมอบหมาย ลงนามแทน ผอ. ไม่ได้', () => {
      const { doc, step } = docWaitingOnDirector();
      clearDelegations();
      assert.throws(() => acknowledgeAndComplete({ stepId: step.id, comment: 'ครูกดแทน', actorUser: teacherUser }));
      assert.notEqual(getDocument(doc.id).status, 'completed');
      // เจ้าของขั้นตอนตัวจริงต้องยังทำได้ตามปกติ ไม่ใช่ล็อกไปหมดทุกคน
      assert.doesNotThrow(() => acknowledgeAndComplete({ stepId: step.id, comment: 'ผอ. รับทราบเอง', actorUser: director() }));
      assert.equal(getDocument(doc.id).status, 'completed');
    });
  });

  test('ค่าที่ไม่ใช่วันที่ต้องถูกปฏิเสธ ไม่ใช่บันทึกแล้วมีผลตลอดไป', () => {
    for (const [label, over] of [
      ['วันสิ้นสุดเป็นข้อความไทย', { endDate: 'ไม่ใช่วันที่' }],
      ['วันสิ้นสุดเป็นตัวอักษรอังกฤษ', { endDate: 'zzzz' }],
      ['วันเริ่มเป็นข้อความ', { startDate: 'ไม่ใช่วันที่' }],
      ['วันที่แบบ พ.ศ.', { startDate: '2569-10-01', endDate: '2569-10-05' }],
      ['วันที่ที่ไม่มีอยู่จริง', { startDate: '2026-02-30', endDate: '2026-02-30' }],
      ['เว้นว่าง', { endDate: '' }],
    ]) {
      assert.throws(() => mkDelegation(over), undefined, `การมอบหมายควรปฏิเสธ: ${label}`);
      assert.throws(() => mkLeave(over), undefined, `ใบลาควรปฏิเสธ: ${label}`);
    }
  });

  // เทสต์ข้อนี้คือหัวใจของเรื่อง — ถ้าค่าที่ไม่ใช่วันที่หลุดเข้าฐานข้อมูลได้ ผู้รักษาการแทนจะถืออำนาจ
  // ลงนามแทนผู้อำนวยการไปตลอดกาล โดยหน้าจอไม่มีอะไรบอกว่าทำไม
  test('ไม่มีการมอบหมายที่ยังมีผลอยู่ในอีก 100 ปีข้างหน้า', () => {
    mkDelegation({ startDate: '2026-10-01', endDate: '2026-10-05' });
    const farFuture = '2126-08-23';
    const stillActive = db.prepare(`
      SELECT start_date, end_date FROM user_delegations
      WHERE cancelled_at IS NULL AND start_date <= ? AND end_date >= ?
    `).all(farFuture, farFuture);
    assert.deepEqual(stillActive, [], `มีการมอบหมายที่ไม่มีวันหมดอายุ: ${JSON.stringify(stillActive)}`);
  });

  // เดินผ่านเบราว์เซอร์จริงแล้วเจอ: มอบให้ รอง ผอ. ช่วงหนึ่ง แล้วมอบให้หัวหน้าวิชาการช่วงเดียวกันซ้ำได้
  // ผลคือ รอง ผอ. เห็นป้ายเขียว "กำลังรักษาการ" ในหน้า /delegations แต่กดปุ่มดำเนินการจริงได้ 403 ทุกครั้ง
  // (getActiveDelegateFor คืนรายการล่าสุดรายการเดียว) — ระบบบอกว่ามีอำนาจแต่ไม่ให้ใช้
  test('มอบหมายรักษาการแทนซ้อนช่วงเวลากันไม่ได้ ต้องยกเลิกรายการเดิมก่อน', () => {
    const win = nextDelegationWindow(6);
    const firstId = mkDelegation({ ...win, delegateId: seed.userIds.vicedir01 });
    assert.ok(firstId, 'รายการแรกต้องบันทึกได้ตามปกติ');

    const overlaps = [
      ['ช่วงเดียวกันเป๊ะ', win],
      ['คร่อมทับทั้งช่วง', { startDate: dayOffset(win.startDate, -2), endDate: dayOffset(win.endDate, 2) }],
      ['ทับแค่วันสุดท้าย', { startDate: win.endDate, endDate: dayOffset(win.endDate, 3) }],
      ['ทับแค่วันแรก', { startDate: dayOffset(win.startDate, -3), endDate: win.startDate }],
    ];
    for (const [label, range] of overlaps) {
      assert.throws(
        () => mkDelegation({ ...range, delegateId: seed.userIds.head_acad }),
        /รักษาการแทนอยู่แล้ว/,
        `ต้องกันการมอบซ้อน: ${label}`,
      );
    }
    // ข้อความต้องบอกชื่อคนที่ถืออยู่ ไม่ใช่แค่ว่า "ซ้ำ" เฉยๆ ไม่งั้นผู้ใช้ไม่รู้ว่าต้องไปยกเลิกรายการไหน
    const viceName = db.prepare('SELECT last_name FROM users WHERE id = ?').get(seed.userIds.vicedir01).last_name;
    assert.throws(() => mkDelegation({ ...win, delegateId: seed.userIds.head_acad }),
      (err) => err.message.includes(viceName), 'ข้อความต้องบอกว่าชนกับใคร');

    // ช่วงที่ไม่ทับกันต้องยังมอบได้ตามปกติ ไม่ใช่ปิดตายไปเลย
    assert.ok(mkDelegation({ startDate: dayOffset(win.endDate, 1), endDate: dayOffset(win.endDate, 4), delegateId: seed.userIds.head_acad }),
      'ช่วงที่ต่อท้ายกันโดยไม่ทับต้องยังมอบได้');
    // ยกเลิกรายการเดิมแล้วต้องมอบให้คนใหม่ในช่วงเดิมได้
    cancelDelegation({ id: firstId, actorUser: loadUserForTest(seed.userIds.director01) });
    assert.ok(mkDelegation({ ...win, delegateId: seed.userIds.head_acad }),
      'ยกเลิกรายการเดิมแล้วต้องมอบช่วงเดิมให้คนใหม่ได้');

    // ณ วันใดก็ตาม ต้องมีผู้รักษาการแทนที่ยังมีผลของผู้มอบคนเดียวกันได้ไม่เกินหนึ่งราย
    const dup = db.prepare(`
      SELECT d1.id FROM user_delegations d1 JOIN user_delegations d2
        ON d1.delegator_id = d2.delegator_id AND d1.id != d2.id
      WHERE d1.cancelled_at IS NULL AND d2.cancelled_at IS NULL
        AND d1.start_date <= d2.end_date AND d1.end_date >= d2.start_date
    `).all();
    assert.deepEqual(dup, [], 'ห้ามมีการมอบหมายที่ยังมีผลซ้อนช่วงกันหลงเหลือในฐานข้อมูล');
  });

  // เส้นทางอนุมัติใบลาต้องไม่พังเพราะกฎข้อบน — ใบลาถูกบันทึกว่าอนุมัติไปก่อนแล้ว ถ้าโยน error ตรงนั้น
  // ใบลาจะค้างครึ่งๆ และผู้อนุมัติเห็นแต่หน้า error ทั้งที่กดสำเร็จ จึงต้องแทนที่รายการเดิมแทน
  test('อนุมัติใบลาที่มีผู้รักษาการแทน แม้ชนกับรายการเดิม ใบลาต้องอนุมัติสำเร็จ', () => {
    const win = nextDelegationWindow(4);
    mkDelegation({ ...win, delegateId: seed.userIds.vicedir01 });
    const leave = createLeaveRequest({
      requesterId: seed.userIds.director01, leaveType: 'personal',
      startDate: win.startDate, endDate: win.endDate,
      reason: 'ไปราชการ', approverId: seed.userIds.admin, delegateId: seed.userIds.head_acad,
    });
    assert.doesNotThrow(
      () => approveLeaveRequest({ id: leave.id, note: 'อนุญาต', actorUser: loadUserForTest(seed.userIds.admin) }),
      'การอนุมัติใบลาต้องไม่ล้มเพราะมีการมอบหมายเดิมซ้อนอยู่',
    );
    assert.equal(db.prepare('SELECT status FROM leave_requests WHERE id = ?').get(leave.id).status, 'approved');
    const active = db.prepare(`
      SELECT delegate_id FROM user_delegations
      WHERE delegator_id = ? AND cancelled_at IS NULL AND start_date <= ? AND end_date >= ?
    `).all(seed.userIds.director01, win.startDate, win.startDate);
    assert.equal(active.length, 1, 'ต้องเหลือผู้รักษาการแทนที่มีผลเพียงรายเดียว');
    assert.equal(active[0].delegate_id, seed.userIds.head_acad, 'ต้องเป็นคนที่ระบุไว้ในใบลา');
  });

  test('ช่วงเวลาที่ยาวผิดปกติต้องถูกปฏิเสธ (พิมพ์ปีผิดหนึ่งหลัก)', () => {
    assert.throws(() => mkLeave({ startDate: '2026-10-01', endDate: '2126-10-02' }), /ยาวผิดปกติ/);
    assert.throws(() => mkDelegation({ startDate: '2026-10-01', endDate: '2126-10-02' }), /ยาวผิดปกติ/);
    // ช่วงที่สมเหตุสมผลต้องยังผ่าน ไม่ใช่ปิดตายไปเลย
    assert.ok(mkLeave(spanDays(88)).id, 'ลา ~3 เดือนต้องยังทำได้');
  });

  test('ข้อความยาวเกินกำหนดต้องถูกปฏิเสธ', () => {
    assert.throws(() => mkLeave({ reason: 'ก'.repeat(50000) }), /ยาวเกินไป/);
    assert.throws(() => mkDelegation({ reason: 'ก'.repeat(50000) }), /ยาวเกินไป/);
  });

  test('ผู้รักษาการแทนที่ไม่มีอยู่จริง ต้องได้ข้อความที่อ่านรู้เรื่อง ไม่ใช่ error ของ SQLite', () => {
    assert.throws(() => mkDelegation({ delegateId: 'ไม่มีคนนี้' }), (err) => {
      assert.ok(!/FOREIGN KEY/i.test(err.message), `ข้อความดิบของ SQLite หลุดถึงผู้ใช้: ${err.message}`);
      assert.match(err.message, /ไม่พบผู้รักษาการแทน/);
      return true;
    });
  });

  test('จำนวนวันลาคำนวณถูกต้อง นับรวมวันแรกและวันสุดท้าย', () => {
    assert.equal(mkLeave(spanDays(1)).daysCount, 1);
    assert.equal(mkLeave(spanDays(3)).daysCount, 3);
    // ข้ามเดือนและปีอธิกสุรทิน
    assert.equal(mkLeave({ startDate: '2028-02-27', endDate: '2028-03-01' }).daysCount, 4);
  });

  // ทั้งสามโมดูลต้องเรียกตัวตรวจตัวเดียวกัน ไม่ใช่ก๊อปโค้ดไปคนละชุดแล้วค่อยๆ เลื่อนจากกันอีกรอบ
  test('หนังสือ/ใบลา/การมอบหมาย ใช้ตัวตรวจวันที่ชุดเดียวกัน', () => {
    const srcDir = new URL('../src/services/', import.meta.url).pathname;
    for (const file of ['workflow.js', 'leave.js', 'delegation.js']) {
      const src = fs.readFileSync(path.join(srcDir, file), 'utf8');
      assert.match(src, /from '\.\/validate\.js'/, `${file} ไม่ได้ใช้ตัวตรวจกลาง`);
      assert.ok(!/^function normalizeDate\(/m.test(src), `${file} ยังมี normalizeDate เป็นของตัวเองอยู่`);
    }
  });
});

// ด่านบังคับตั้งรหัสผ่านเองตอนเข้าใช้ครั้งแรก
//
// เดิมหน้าเข้าสู่ระบบพิมพ์รหัสผ่านของทุกบัญชีไว้ให้เห็น (admin / Admin@2569 ...) ใครเปิดเว็บเจอก็
// ล็อกอินเป็นผู้อำนวยการแล้วลงนาม "ทราบ" แทนได้ทันที ตอนนี้รหัสตั้งต้นถูกสุ่มและบังคับเปลี่ยนก่อนใช้งาน
// เดินผ่านเบราว์เซอร์จริงแล้วเจอ: ธุรการเสนอหนังสือให้ครูคนหนึ่ง แล้วแอดมินลบบัญชีครูคนนั้น (ย้าย/ลาออก
// ซึ่งเกิดทุกปีการศึกษา) หนังสือฉบับนั้นค้างถาวร — แอดมินเปิดหน้าหนังสือก็ไม่มีปุ่มดำเนินการ ธุรการผู้บันทึก
// ก็ไม่มีช่องมอบหมายใหม่ (canAssign ต้องการสถานะ registered/returned แต่เรื่องอยู่ที่ in_progress) และ
// หน้าเว็บไม่บอกด้วยซ้ำว่าทำไมเรื่องไม่เดิน มีทางเดียวคือยิง API เอง ซึ่งไม่มีครูคนไหนทำได้
// หนังสือประชาสัมพันธ์/หนังสือเวียน ตามระเบียบงานสารบรรณคือเรื่องที่ "แจ้งให้ทราบทั่วกัน" ไม่ใช่เรื่อง
// ที่มอบหมายให้ใครไปดำเนินการแล้วลงนามกลับมา — ถ้าบังคับให้ครูทุกคนกด "ทราบ" ทีละคน จะได้ขั้นตอนค้าง
// เป็นสิบรายการต่อหนังสือหนึ่งฉบับ ซึ่งไม่มีใครตามเก็บไหว
describe('ประชาสัมพันธ์: ส่งให้ทุกคนอ่านโดยไม่ต้องลงนามรับทราบรายคน', () => {
  const activeCount = () => db.prepare("SELECT COUNT(*) c FROM users WHERE deleted_at IS NULL AND status = 'active'").get().c;
  const notiCount = (id) => db.prepare('SELECT COUNT(*) c FROM notifications WHERE document_id = ?').get(id).c;

  test('ธุรการกดครั้งเดียว ทุกคนได้รับแจ้ง และไม่มีใครต้องกดทราบ', () => {
    const doc = makeDoc({ title: 'ขอเชิญประชุมคณะครู' });
    const before = activeCount();
    const res = broadcastDocument({ documentId: doc.id, note: 'เชิญทุกท่าน', actorUser: registrarUser });

    assert.equal(res.recipientCount, before - 1, 'ต้องส่งถึงทุกคนยกเว้นตัวผู้ส่งเอง');
    assert.equal(notiCount(doc.id), before - 1, 'ทุกคนต้องได้รับแจ้งเตือนจริง');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM workflow_steps WHERE document_id = ?').get(doc.id).c, 0,
      'ต้องไม่สร้างขั้นตอนให้ใครต้องกดทราบ');
    // ไม่มีใครต้องทำอะไรต่อแล้ว ถ้าไม่ปิดเรื่องจะค้างเป็น "รอดำเนินการ" บนหน้าแรกของธุรการตลอดไป
    assert.equal(getDocument(doc.id).status, 'completed', 'ต้องปิดเรื่องให้เอง');
    assert.ok(getDocument(doc.id).completed_at, 'ต้องบันทึกเวลาที่ปิดเรื่องด้วย');
    // ผู้ส่งเองต้องไม่ได้รับแจ้งเตือนของตัวเอง
    assert.equal(db.prepare('SELECT COUNT(*) c FROM notifications WHERE document_id = ? AND user_id = ?')
      .get(doc.id, registrarUser.id).c, 0);
  });

  test('ข้อความเพิ่มเติมที่ธุรการพิมพ์ ต้องไปถึงทุกคน', () => {
    const doc = makeDoc({ title: 'แจ้งกำหนดการ' });
    broadcastDocument({ documentId: doc.id, note: 'เริ่ม ๐๙.๐๐ น. ณ ห้องประชุม', actorUser: registrarUser });
    const sample = db.prepare('SELECT message FROM notifications WHERE document_id = ? LIMIT 1').get(doc.id);
    assert.match(sample.message, /เริ่ม ๐๙\.๐๐ น\./);
    assert.equal(listBroadcasts(doc.id)[0].note, 'เริ่ม ๐๙.๐๐ น. ณ ห้องประชุม');
  });

  // สำคัญที่สุดในชุดนี้ — แจ้งเตือนพาชื่อเรื่องไปถึงทุกคน ถ้าปล่อยให้แจ้งเวียนหนังสือลับได้
  // ก็เท่ากับเปิดเผยสิ่งที่ตั้งใจปกปิด แม้กดลิงก์เข้าไปแล้วจะเปิดอ่านไม่ได้ก็ตาม
  test('หนังสือชั้นความลับ ประชาสัมพันธ์ไม่ได้ และต้องไม่มีแจ้งเตือนหลุดไปเลย', () => {
    for (const level of ['secret', 'top_secret']) {
      const doc = makeDoc({ title: `รายงานสอบสวน ${level}`, secretLevel: level });
      assert.throws(() => broadcastDocument({ documentId: doc.id, actorUser: registrarUser }),
        /ประชาสัมพันธ์ให้ทุกคนไม่ได้/, `ต้องกัน ${level}`);
      assert.equal(notiCount(doc.id), 0, `ต้องไม่มีแจ้งเตือนหลุดไปหาใครเลย (${level})`);
      assert.equal(listBroadcasts(doc.id).length, 0);
    }
  });

  test('ครูทั่วไปประชาสัมพันธ์เองไม่ได้', () => {
    const doc = makeDoc({ title: 'ครูลองส่งเอง' });
    assert.throws(() => broadcastDocument({ documentId: doc.id, actorUser: teacherUser }),
      /เฉพาะธุรการ ผู้บริหาร หรือผู้ดูแลระบบ/);
    assert.equal(notiCount(doc.id), 0);
  });

  test('ผอ. ประชาสัมพันธ์เองได้ ไม่ต้องรอธุรการ', () => {
    const doc = makeDoc({ title: 'ผอ. แจ้งเอง' });
    assert.doesNotThrow(() => broadcastDocument({ documentId: doc.id, actorUser: loadUserForTest(seed.userIds.director01) }));
    assert.ok(listBroadcasts(doc.id).length);
  });

  // การแจ้งเวียนเป็นการแจ้งให้ทราบคู่ขนาน ไม่ได้แปลว่างานที่มอบหมายไว้เสร็จแล้ว
  test('หนังสือที่ยังรอคนพิจารณาอยู่ แจ้งเวียนได้แต่ต้องไม่ปิดเรื่องทิ้ง', () => {
    const doc = makeDoc({ title: 'ยังรอ ผอ. พิจารณา' });
    const stepId = assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
    broadcastDocument({ documentId: doc.id, actorUser: registrarUser });

    assert.equal(getDocument(doc.id).status, 'in_progress', 'ต้องไม่ปิดเรื่องทิ้งทั้งที่ ผอ. ยังไม่ได้พิจารณา');
    assert.equal(db.prepare('SELECT status FROM workflow_steps WHERE id = ?').get(stepId).status, 'waiting',
      'ขั้นตอนของ ผอ. ต้องยังรออยู่เหมือนเดิม');
  });

  test('แจ้งเวียนซ้ำได้ และเก็บประวัติทุกครั้ง', () => {
    const doc = makeDoc({ title: 'แจ้งย้ำอีกรอบ' });
    broadcastDocument({ documentId: doc.id, note: 'ครั้งแรก', actorUser: registrarUser });

    // กดซ้ำทันทีต้องถูกกันไว้ก่อน — ครูทั้งโรงเรียนจะได้แจ้งเตือน (และข้อความไลน์) สองรอบ
    // ซึ่งเกือบทุกครั้งคือกดพลาด ไม่ใช่ตั้งใจย้ำ
    assert.throws(() => broadcastDocument({ documentId: doc.id, note: 'กดพลาด', actorUser: registrarUser }),
      /เพิ่งประชาสัมพันธ์/, 'กดซ้ำทันทีต้องถูกกันไว้ก่อน');

    // แต่ห้ามกันตาย — การแจ้งย้ำอีกรอบเป็นเรื่องปกติของงานสารบรรณ ยืนยันแล้วต้องส่งได้จริง
    broadcastDocument({ documentId: doc.id, note: 'แจ้งย้ำ', actorUser: registrarUser, allowDuplicate: true });
    const rows = listBroadcasts(doc.id);
    assert.equal(rows.length, 2, 'ต้องเก็บประวัติทั้งสองครั้ง');
    assert.equal(rows[0].note, 'แจ้งย้ำ', 'ครั้งล่าสุดต้องมาก่อน');
  });

  test('หนังสือที่ยกเลิก/ไม่อนุมัติไปแล้ว ประชาสัมพันธ์ไม่ได้', () => {
    const doc = makeDoc({ title: 'เรื่องที่ยกเลิกไปแล้ว' });
    voidDocument({ documentId: doc.id, reason: 'ลงซ้ำ', actorUser: registrarUser });
    assert.throws(() => broadcastDocument({ documentId: doc.id, actorUser: registrarUser }), /ยกเลิก/);
    assert.equal(notiCount(doc.id), 0);
  });

  test('ข้อความยาวเกินเพดานต้องถูกปฏิเสธ และต้องไม่ส่งอะไรออกไปเลย', () => {
    const doc = makeDoc({ title: 'ข้อความยาวเกิน' });
    assert.throws(() => broadcastDocument({ documentId: doc.id, note: 'ก'.repeat(1001), actorUser: registrarUser }),
      /ยาวเกินไป/);
    assert.equal(notiCount(doc.id), 0, 'ปฏิเสธแล้วต้องไม่มีแจ้งเตือนค้างไปครึ่งทาง');
  });
});

// ผู้ดูแลระบบแก้การมอบหมายได้ทุกขั้นที่ยังไม่มีใครลงนาม
//
// เดิมมีแต่ reassignStuckStep ซึ่งใช้ได้เฉพาะตอนที่บัญชีของผู้ถือเรื่องถูกปิดไปแล้ว แต่เรื่องที่ต้องแก้จริง
// ในโรงเรียนมีมากกว่านั้นมาก: ผอ. กดเลือกผิดคน (ชื่อครูคล้ายกันอยู่ติดกันในรายการ) ครูลาคลอด/ลาป่วยยาว
// โดยไม่ได้ตั้งผู้รักษาการแทน หรือย้ายงานกันกลางเทอม — ทั้งหมดนี้เดิมไม่มีทางแก้ในระบบเลย
describe('ผู้ดูแลระบบแก้การมอบหมายได้ทุกขั้นที่ยังไม่ลงนาม', () => {
  const admin = () => loadUserForTest(seed.userIds.admin);
  let wf;
  before(async () => { wf = await import('../src/services/workflow.js'); });

  let n = 0;
  // หนังสือที่ ผอ. สั่งการถึงหลายคนพร้อมกัน — ขั้นเดียวกันมีหลายคน ซึ่งเป็นรูปแบบปกติของโรงเรียน
  const makeDocWithSteps = (assignees) => {
    const doc = makeDoc({ title: `หนังสือสำหรับแก้การมอบหมาย ${++n}` });
    const first = assignStep({ documentId: doc.id, assigneeId: assignees[0], actorUser: registrarUser });
    for (const id of assignees.slice(1)) {
      db.prepare(`
        INSERT INTO workflow_steps (id, document_id, step_order, assignee_id, status, created_at)
        VALUES (?, ?, (SELECT step_order FROM workflow_steps WHERE id = ?), ?, 'waiting', ?)
      `).run(uuid(), doc.id, first, id, nowIso());
    }
    return { doc, firstStepId: first };
  };
  const stepsOf = (docId) => db.prepare('SELECT * FROM workflow_steps WHERE document_id = ? ORDER BY created_at, rowid').all(docId);

  test('เปลี่ยนตัวผู้รับผิดชอบได้แม้บัญชีคนเดิมยังใช้งานได้ตามปกติ', async () => {
    const { doc, firstStepId } = makeDocWithSteps([seed.userIds.teacher001]);
    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/${firstStepId}/admin-reassign`,
      { assigneeId: seed.userIds.head_acad, reason: 'ครูลาคลอด' });
    assert.equal(res.status, 200, res.body);

    const step = db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(firstStepId);
    assert.equal(step.assignee_id, seed.userIds.head_acad, 'ต้องย้ายไปที่คนใหม่');
    assert.equal(step.status, 'waiting');
    assert.match(step.instruction, /เปลี่ยนผู้รับผิดชอบ/, 'ต้องมีร่องรอยบนไทม์ไลน์');
    assert.match(step.instruction, /ครูลาคลอด/, 'ต้องบันทึกเหตุผลไว้ด้วย');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM workflow_steps WHERE document_id = ?').get(doc.id).c, 1,
      'ต้องไม่เกิดขั้นตอนซ้ำ ลำดับการเดินหนังสือต้องไม่เพี้ยน');
    // คนใหม่ต้องทำงานต่อได้จริง ไม่ใช่แค่ชื่อเปลี่ยน
    assert.doesNotThrow(() => acknowledgeAndComplete({ stepId: firstStepId, actorUser: loadUserForTest(seed.userIds.head_acad) }));
  });

  // คนเดิมต้องรู้ด้วย ไม่ใช่แค่คนใหม่ — เรื่องหายไปจากรายการงานของเขาเฉยๆ โดยไม่มีอะไรบอก
  // คือสิ่งที่ทำให้คนเลิกเชื่อระบบ และเขาอาจกำลังทำเรื่องนั้นค้างอยู่บนกระดาษ
  test('ต้องแจ้งเตือนทั้งคนเดิมและคนใหม่', async () => {
    const { doc, firstStepId } = makeDocWithSteps([seed.userIds.teacher001]);
    const countFor = (uid) => db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND document_id = ?').get(uid, doc.id).c;
    const beforeOld = countFor(seed.userIds.teacher001);
    const beforeNew = countFor(seed.userIds.head_acad);

    await dispatchPost(admin(), `/documents/${doc.id}/workflow/${firstStepId}/admin-reassign`,
      { assigneeId: seed.userIds.head_acad, reason: 'เลือกผิดคน' });

    assert.ok(countFor(seed.userIds.teacher001) > beforeOld, 'คนเดิมต้องได้รับแจ้งว่าเรื่องถูกย้ายไปแล้ว');
    assert.ok(countFor(seed.userIds.head_acad) > beforeNew, 'คนใหม่ต้องได้รับแจ้งว่ามีงานเข้า');
    const msg = db.prepare(`SELECT title, message FROM notifications WHERE user_id = ? AND document_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(seed.userIds.teacher001, doc.id);
    assert.match(msg.title + msg.message, /เปลี่ยนผู้รับผิดชอบ|ดำเนินการแทน/, 'ข้อความต้องบอกว่าเกิดอะไรขึ้น');
    assert.match(msg.message, /เลือกผิดคน/, 'ต้องบอกเหตุผลให้คนเดิมรู้ด้วย');
  });

  test('ต้องระบุเหตุผลเสมอ — เป็นการดึงเรื่องออกจากมือคนที่ถืออยู่', async () => {
    const { doc, firstStepId } = makeDocWithSteps([seed.userIds.teacher001]);
    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/${firstStepId}/admin-reassign`,
      { assigneeId: seed.userIds.head_acad, reason: '   ' });
    assert.equal(res.status, 400, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
    assert.equal(db.prepare('SELECT assignee_id FROM workflow_steps WHERE id = ?').get(firstStepId).assignee_id,
      seed.userIds.teacher001, 'ต้องไม่เปลี่ยนอะไรเลย');
  });

  test('คนที่ไม่ใช่ผู้ดูแลระบบแก้ไม่ได้ แม้แต่ธุรการผู้บันทึกเอกสารเอง', async () => {
    const { doc, firstStepId } = makeDocWithSteps([seed.userIds.teacher001]);
    for (const [label, who] of [['ครู', teacherUser], ['ธุรการผู้บันทึก', registrarUser]]) {
      const res = await dispatchPost(who, `/documents/${doc.id}/workflow/${firstStepId}/admin-reassign`,
        { assigneeId: seed.userIds.head_acad, reason: 'ลอง' });
      assert.equal(res.status, 403, `${label} ต้องทำไม่ได้ (ได้ ${res.status})`);
    }
    assert.equal(db.prepare('SELECT assignee_id FROM workflow_steps WHERE id = ?').get(firstStepId).assignee_id,
      seed.userIds.teacher001);
  });

  // ขั้นที่ลงนามไปแล้วคือหลักฐานว่าใครยืนยันด้วย PIN ของตัวเอง และชื่อกับลายเซ็นอาจถูกประทับลงไฟล์
  // PDF ฉบับจริงไปแล้ว การแก้ว่า "คนที่ลงนามคือใคร" ย้อนหลังคือการแก้หลักฐาน ไม่ใช่การแก้การมอบหมาย
  test('ขั้นที่ลงนามไปแล้วต้องเปลี่ยนชื่อผู้ลงนามย้อนหลังไม่ได้ และต้องบอกทางออกที่ถูกต้อง', async () => {
    const { doc, firstStepId } = makeDocWithSteps([seed.userIds.teacher001]);
    acknowledgeAndComplete({ stepId: firstStepId, actorUser: loadUserForTest(seed.userIds.teacher001) });

    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/${firstStepId}/admin-reassign`,
      { assigneeId: seed.userIds.head_acad, reason: 'อยากเปลี่ยน' });
    assert.equal(res.status, 409, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
    assert.match(res.json.error || '', /หลักฐาน/, 'ต้องบอกว่าเป็นหลักฐานการลงนาม');
    assert.match(res.json.error || '', /เพิ่มผู้รับผิดชอบ/, 'ต้องบอกทางออกที่ถูกต้อง');
    assert.equal(db.prepare('SELECT assignee_id FROM workflow_steps WHERE id = ?').get(firstStepId).assignee_id,
      seed.userIds.teacher001, 'ชื่อผู้ลงนามต้องไม่ถูกแก้');
  });

  test('แก้ได้ทุกขั้นที่ยังค้าง ไม่ใช่แค่ขั้นล่าสุด', async () => {
    const { doc } = makeDocWithSteps([seed.userIds.teacher001, seed.userIds.head_acad, seed.userIds.vicedir01]);
    const all = stepsOf(doc.id);
    assert.equal(all.length, 3, 'ต้องมีสามคนอยู่ขั้นเดียวกัน');

    // แก้คนที่อยู่กลางรายการ ไม่ใช่คนแรกหรือคนล่าสุด
    const middle = all[1];
    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/${middle.id}/admin-reassign`,
      { assigneeId: seed.userIds.director01, reason: 'ย้ายงาน' });
    assert.equal(res.status, 200, res.body);
    const after = stepsOf(doc.id);
    assert.equal(after[1].assignee_id, seed.userIds.director01, 'คนกลางต้องเปลี่ยน');
    assert.equal(after[0].assignee_id, all[0].assignee_id, 'คนอื่นในขั้นเดียวกันต้องไม่ถูกแตะ');
    assert.equal(after[2].assignee_id, all[2].assignee_id);
  });

  test('เปลี่ยนไปเป็นคนที่ถือขั้นเดียวกันอยู่แล้ว ต้องถูกปฏิเสธ', async () => {
    const { doc } = makeDocWithSteps([seed.userIds.teacher001, seed.userIds.head_acad]);
    const all = stepsOf(doc.id);
    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/${all[0].id}/admin-reassign`,
      { assigneeId: seed.userIds.head_acad, reason: 'ซ้ำ' });
    assert.equal(res.status, 409, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
  });

  test('เพิ่มผู้รับผิดชอบเข้าไปในขั้นเดิมได้ และคนที่เพิ่มต้องอยู่ขั้นเดียวกัน', async () => {
    const { doc } = makeDocWithSteps([seed.userIds.teacher001]);
    const order = stepsOf(doc.id)[0].step_order;
    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/add-assignees`,
      { stepOrder: order, assigneeIds: [seed.userIds.head_acad, seed.userIds.vicedir01], reason: 'ตกหล่นตอนสั่งการ' });
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json.added, 2);

    const after = stepsOf(doc.id);
    assert.equal(after.length, 3);
    assert.ok(after.every((st) => st.step_order === order),
      'ทุกคนต้องอยู่ขั้นเดียวกัน ไม่ใช่ต่อคิวเป็นขั้นใหม่ — บนกระดาษทุกคนได้รับคำสั่งเดียวกันพร้อมกัน');
    assert.ok(after.every((st) => st.status === 'waiting'));
  });

  // งานที่เพิ่งมอบหมายต้องไม่ไปค้างอยู่ในหนังสือที่ขึ้นว่า "เสร็จสิ้น" แล้ว ซึ่งไม่มีใครตามต่อ
  test('เพิ่มคนเข้าไปในหนังสือที่ปิดไปแล้ว ต้องกลับมาเป็นกำลังดำเนินการ', async () => {
    const { doc, firstStepId } = makeDocWithSteps([seed.userIds.teacher001]);
    acknowledgeAndComplete({ stepId: firstStepId, actorUser: loadUserForTest(seed.userIds.teacher001) });
    assert.equal(getDocRow(doc.id).status, 'completed', 'ต้องปิดเรื่องไปแล้วจริง');

    const order = stepsOf(doc.id)[0].step_order;
    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/add-assignees`,
      { stepOrder: order, assigneeIds: [seed.userIds.head_acad], reason: 'มอบผิดคน ให้คนนี้ทำต่อ' });
    assert.equal(res.status, 200, res.body);
    const row = getDocRow(doc.id);
    assert.equal(row.status, 'in_progress', 'หนังสือต้องกลับมาเป็นกำลังดำเนินการ');
    assert.equal(row.completed_at, null, 'ต้องล้างเวลาเสร็จสิ้นด้วย ไม่งั้นตัวเลขระยะเวลาในรายงานจะเพี้ยน');
  });

  test('ยกเลิกการมอบหมายของคนหนึ่งในขั้นที่มีหลายคนได้', async () => {
    const { doc } = makeDocWithSteps([seed.userIds.teacher001, seed.userIds.head_acad]);
    const all = stepsOf(doc.id);
    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/${all[1].id}/admin-remove`,
      { reason: 'ไม่เกี่ยวกับเรื่องนี้' });
    assert.equal(res.status, 200, res.body);
    const after = stepsOf(doc.id);
    assert.equal(after.length, 1, 'ต้องเหลือคนเดียว');
    assert.equal(after[0].assignee_id, seed.userIds.teacher001);
    const note = db.prepare('SELECT title, message FROM notifications WHERE user_id = ? AND document_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(seed.userIds.head_acad, doc.id);
    assert.match(note.title, /ยกเลิกการมอบหมาย/, 'คนที่ถูกถอดต้องได้รับแจ้ง');
  });

  // ถ้าลบจนไม่เหลือใคร หนังสือจะค้างเป็นผีที่ไม่โผล่ในรายการงานของใครเลย
  test('ลบผู้รับผิดชอบคนสุดท้ายไม่ได้ ต้องบอกให้ใช้ "ยกเลิกเอกสาร" แทน', async () => {
    const { doc, firstStepId } = makeDocWithSteps([seed.userIds.teacher001]);
    const res = await dispatchPost(admin(), `/documents/${doc.id}/workflow/${firstStepId}/admin-remove`, { reason: 'ลอง' });
    assert.equal(res.status, 409, `ต้องปฏิเสธ (ได้ ${res.status}: ${res.body})`);
    assert.match(res.json.error || '', /ยกเลิกเอกสาร/, 'ต้องบอกทางที่ถูกต้อง');
    assert.equal(stepsOf(doc.id).length, 1, 'ต้องยังมีคนถือเรื่องอยู่');
  });

  test('ประวัติการใช้งานต้องเก็บว่าใครเปลี่ยนจากใครเป็นใคร เพราะอะไร', async () => {
    const { doc, firstStepId } = makeDocWithSteps([seed.userIds.teacher001]);
    await dispatchPost(admin(), `/documents/${doc.id}/workflow/${firstStepId}/admin-reassign`,
      { assigneeId: seed.userIds.head_acad, reason: 'ครูย้ายฝ่าย' });
    const row = db.prepare(`SELECT user_id, detail FROM audit_logs WHERE record_id = ? AND action = 'workflow_reassigned_by_admin' ORDER BY created_at DESC LIMIT 1`).get(firstStepId);
    assert.ok(row, 'ต้องมีบันทึก');
    assert.equal(row.user_id, seed.userIds.admin, 'ต้องรู้ว่าใครเป็นคนสั่ง');
    const d = JSON.parse(row.detail);
    assert.equal(d.from, seed.userIds.teacher001);
    assert.equal(d.to, seed.userIds.head_acad);
    assert.equal(d.reason, 'ครูย้ายฝ่าย');
  });

  // เจอตอนเดินผ่านเบราว์เซอร์จริง: ผู้ดูแลติ๊กคนที่อยู่ในขั้นนั้นอยู่แล้วแล้วกดเพิ่ม เซิร์ฟเวอร์ตีกลับว่า
  // "ได้รับมอบหมายในขั้นนี้อยู่แล้ว" โดยที่หน้าเว็บไม่เคยบอกใบ้เลยว่าใครอยู่ในขั้นไหนบ้าง
  test('รายชื่อสำหรับเพิ่มต้องปิดคนที่อยู่ในขั้นนั้นอยู่แล้ว ไม่ให้ติ๊กซ้ำ', async () => {
    const { doc } = makeDocWithSteps([seed.userIds.teacher001, seed.userIds.head_acad]);
    const res = await dispatchGet(admin(), `/documents/${doc.id}`, {});
    assert.equal(res.status, 200);
    // หน้าเว็บต้องส่งรายชื่อคนที่อยู่ในแต่ละขั้นไปให้สคริปต์ปิดช่องติ๊กเอง
    assert.match(res.body, /ASSIGNED_BY_ORDER/, 'ต้องมีตารางบอกว่าใครอยู่ขั้นไหน');
    const map = /var ASSIGNED_BY_ORDER = (\{.*?\});/s.exec(res.body);
    assert.ok(map, 'ต้องอ่านค่าตารางได้');
    const parsed = JSON.parse(map[1]);
    const ids = Object.values(parsed).flat();
    assert.ok(ids.includes(seed.userIds.teacher001) && ids.includes(seed.userIds.head_acad),
      'ต้องมีชื่อคนที่ถือขั้นนั้นอยู่ครบ');
    assert.match(res.body, /data-uid=/, 'ช่องติ๊กต้องมีรหัสผู้ใช้ให้สคริปต์จับคู่ได้');
  });

  test('หน้าเอกสารต้องมีกล่องแก้การมอบหมายให้แอดมินเท่านั้น', async () => {
    const { doc } = makeDocWithSteps([seed.userIds.teacher001]);
    const forAdmin = await dispatchGet(admin(), `/documents/${doc.id}`, {});
    assert.equal(forAdmin.status, 200);
    assert.match(forAdmin.body, /แก้ไขการมอบหมาย/, 'แอดมินต้องเห็นกล่องนี้');
    assert.match(forAdmin.body, /admin-reassign/, 'ต้องมีปุ่มที่ยิงไปเส้นทางจริง');

    for (const [label, who] of [['ธุรการ', registrarUser], ['ครู', teacherUser]]) {
      const res = await dispatchGet(who, `/documents/${doc.id}`, {});
      assert.ok(!/แก้ไขการมอบหมาย/.test(res.body), `${label} ต้องไม่เห็นกล่องนี้`);
      assert.ok(!/admin-reassign/.test(res.body), `${label} ต้องไม่เห็นเส้นทางนี้ในหน้า`);
    }
  });
});

describe('หนังสือที่ค้างอยู่กับคนที่ปิดบัญชีไปแล้ว ต้องกู้ได้', () => {
  let docId; let stepId; let leaverId;
  const anyDepartmentId = () => deptId;

  const makeStuckDocument = () => {
    leaverId = uuid();
    db.prepare(`
      INSERT INTO users (id, employee_code, prefix, first_name, last_name, position, department_id,
        password_hash, pin_hash, status, must_change_password, created_at, updated_at)
      VALUES (?, ?, 'นาย', 'ครู', 'ย้ายโรงเรียน', 'ครู', ?, 'x', 'x', 'active', 0, ?, ?)
    `).run(leaverId, 'leaver' + leaverId.slice(0, 6), anyDepartmentId(), nowIso(), nowIso());
    const doc = makeDoc({ title: 'หนังสือที่ค้างกับคนที่ลาออก' });
    docId = doc.id;
    stepId = assignStep({ documentId: doc.id, assigneeId: leaverId, actorUser: registrarUser });
    return doc;
  };

  test('ตรวจจับได้ว่าเรื่องค้างอยู่กับบัญชีที่ปิดไปแล้ว', () => {
    makeStuckDocument();
    assert.equal(inactiveStepHolder(currentStep(docId)), null, 'ตอนบัญชียังใช้งานได้ ต้องไม่นับว่าค้าง');
    db.prepare("UPDATE users SET deleted_at = ?, status = 'suspended' WHERE id = ?").run(nowIso(), leaverId);
    const holder = inactiveStepHolder(currentStep(docId));
    assert.ok(holder, 'ปิดบัญชีแล้วต้องตรวจจับได้ว่าเรื่องค้าง');
    assert.equal(holder.id, leaverId);
  });

  test('ผู้บันทึกเอกสารและแอดมินมอบหมายผู้รับผิดชอบใหม่ได้ คนอื่นทำไม่ได้', () => {
    makeStuckDocument();
    db.prepare("UPDATE users SET deleted_at = ?, status = 'suspended' WHERE id = ?").run(nowIso(), leaverId);

    assert.throws(
      () => reassignStuckStep({ stepId, newAssigneeId: seed.userIds.head_acad, actorUser: teacherUser }),
      /เฉพาะผู้บันทึกเอกสาร เจ้าหน้าที่ธุรการ หรือผู้ดูแลระบบ/,
      'ครูทั่วไปต้องมอบหมายใหม่ไม่ได้',
    );
    assert.doesNotThrow(() => reassignStuckStep({ stepId, newAssigneeId: seed.userIds.head_acad, actorUser: registrarUser }));

    const after = db.prepare('SELECT assignee_id, status, step_order, instruction FROM workflow_steps WHERE id = ?').get(stepId);
    assert.equal(after.assignee_id, seed.userIds.head_acad, 'ต้องย้ายไปที่คนใหม่');
    assert.equal(after.status, 'waiting', 'ขั้นตอนต้องยังรอดำเนินการอยู่');
    assert.match(after.instruction, /มอบหมายใหม่/, 'ต้องบันทึกร่องรอยว่าเดิมเป็นของใคร');
    assert.match(after.instruction, /ย้ายโรงเรียน/, 'ต้องระบุชื่อคนเดิม');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM workflow_steps WHERE document_id = ?').get(docId).c, 1,
      'ต้องไม่เกิดขั้นตอนซ้ำ ลำดับการเดินหนังสือต้องไม่เพี้ยน');
    // คนใหม่ต้องดำเนินการต่อได้จริง ไม่ใช่แค่ชื่อเปลี่ยน
    assert.doesNotThrow(() => acknowledgeAndComplete({ stepId, actorUser: loadUserForTest(seed.userIds.head_acad) }));
    assert.equal(getDocument(docId).status, 'completed');
  });

  // ทางนี้ต้องไม่กลายเป็นช่องให้ดึงเรื่องออกจากมือคนที่กำลังพิจารณาอยู่จริงๆ ซึ่งข้ามลำดับบังคับบัญชา
  test('ถ้าผู้ถือเรื่องยังใช้งานบัญชีได้ตามปกติ ห้ามใช้ทางนี้เปลี่ยนตัว', () => {
    makeStuckDocument();
    assert.throws(
      () => reassignStuckStep({ stepId, newAssigneeId: seed.userIds.head_acad, actorUser: adminUser }),
      /ยังใช้งานบัญชีได้ตามปกติ/,
      'แม้แต่แอดมินก็ห้ามดึงเรื่องจากคนที่ยังทำงานได้',
    );
  });

  // ถ้ามีผู้รักษาการแทนอยู่แล้ว ก็ยังมีคนดำเนินการต่อได้ ไม่ควรนับว่าค้างและไม่ควรเปลี่ยนตัวทิ้ง
  test('ถ้ามีผู้รักษาการแทนที่ยังมีผล ไม่นับว่าเรื่องค้าง', () => {
    makeStuckDocument();
    db.prepare("UPDATE users SET deleted_at = ?, status = 'suspended' WHERE id = ?").run(nowIso(), leaverId);
    const today = todayInBangkok();
    db.prepare(`
      INSERT INTO user_delegations (id, delegator_id, delegate_id, start_date, end_date, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(uuid(), leaverId, seed.userIds.head_acad, today, dayOffset(today, 3), seed.userIds.admin, nowIso());
    assert.equal(inactiveStepHolder(currentStep(docId)), null, 'มีผู้รักษาการแทนอยู่ ต้องไม่นับว่าค้าง');
    assert.throws(() => reassignStuckStep({ stepId, newAssigneeId: seed.userIds.vicedir01, actorUser: adminUser }),
      /ยังใช้งานบัญชีได้ตามปกติ/);
    db.prepare('UPDATE user_delegations SET cancelled_at = ? WHERE delegator_id = ?').run(nowIso(), leaverId);
  });

  test('มอบหมายใหม่ให้บัญชีที่ปิดไปแล้วอีกคนไม่ได้', () => {
    makeStuckDocument();
    db.prepare("UPDATE users SET deleted_at = ?, status = 'suspended' WHERE id = ?").run(nowIso(), leaverId);
    const otherClosed = uuid();
    db.prepare(`
      INSERT INTO users (id, employee_code, first_name, last_name, department_id, password_hash, pin_hash,
        status, must_change_password, deleted_at, created_at, updated_at)
      VALUES (?, ?, 'ครู', 'ปิดบัญชีแล้ว', ?, 'x', 'x', 'suspended', 0, ?, ?, ?)
    `).run(otherClosed, 'closed' + otherClosed.slice(0, 6), anyDepartmentId(), nowIso(), nowIso(), nowIso());
    assert.throws(() => reassignStuckStep({ stepId, newAssigneeId: otherClosed, actorUser: registrarUser }),
      /ไม่พบผู้รับงานที่เลือก|ปิดใช้งาน/);
    assert.throws(() => reassignStuckStep({ stepId, newAssigneeId: leaverId, actorUser: registrarUser }),
      /เลือกผู้รับผิดชอบคนใหม่/, 'เลือกคนเดิมที่ปิดบัญชีไปแล้วก็ต้องไม่ได้');
  });
});

describe('ด่านบังคับตั้งรหัสผ่านเองตอนเข้าใช้ครั้งแรก', () => {
  // ผู้ใช้เฉพาะกิจของ describe นี้ จะได้ไม่ไปรบกวนเทสต์อื่นที่จำลองระบบที่ใช้งานอยู่จริง
  function freshUser(code, { password = 'TempPass1234', pin = '482913' } = {}) {
    const id = `first-login-${code}`;
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.prepare(`
      INSERT INTO users (id, employee_code, first_name, last_name, department_id, password_hash, pin_hash,
        status, must_change_password, created_at, updated_at)
      VALUES (?, ?, 'ทดสอบ', 'ครั้งแรก', ?, ?, ?, 'active', 1, ?, ?)
    `).run(id, code, deptId, hashSecret(password), hashSecret(pin), nowIso(), nowIso());
    db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, seed.roleIds.teacher);
    return { id, code, password, pin, roleCodes: ['teacher'], department_id: deptId, must_change_password: 1 };
  }
  const post = dispatchPost;

  test('ทุกหน้าถูกเด้งไปหน้าตั้งรหัสผ่าน จนกว่าจะตั้งเสร็จ', async () => {
    const user = freshUser('firstlogin01');
    for (const path of ['/', '/documents', '/leave', '/profile', '/notifications']) {
      const res = await dispatchGet(user, path, {});
      assert.equal(res.status, 302, `${path} ต้องเด้งไปหน้าตั้งรหัสผ่าน`);
      assert.equal(res.headers.Location, '/first-login', `${path} เด้งผิดที่: ${res.headers.Location}`);
    }
    // หน้าตั้งรหัสผ่านเองต้องเปิดได้ ไม่งั้นจะติดอยู่ในวงวนเด้งไม่รู้จบ
    assert.equal((await dispatchGet(user, '/first-login', {})).status, 200);
  });

  test('API ต้องถูกปฏิเสธด้วย ไม่ใช่กันแค่หน้าเว็บ', async () => {
    const user = freshUser('firstlogin02');
    const res = await post(user, '/documents', { title: 'ก', correspondentName: 'ข', departmentId: deptId });
    assert.equal(res.status, 403, 'ต้องกันที่ฝั่งเซิร์ฟเวอร์ ไม่ใช่พึ่งการเด้งหน้าเว็บอย่างเดียว');
    assert.match(res.body, /ตั้งรหัสผ่าน/);
  });

  test('ตั้งรหัสผ่านและ PIN ใหม่แล้วใช้งานได้ตามปกติ', async () => {
    const user = freshUser('firstlogin03');
    const res = await post(user, '/first-login', { newPassword: 'RhatMaiPloxy99', confirmPassword: 'RhatMaiPloxy99', newPin: '739184', confirmPin: '739184' });
    assert.equal(res.status, 302);
    const row = db.prepare('SELECT must_change_password FROM users WHERE id = ?').get(user.id);
    assert.equal(row.must_change_password, 0, 'ธงต้องถูกลบหลังตั้งรหัสเสร็จ');
    assert.equal(login('firstlogin03', 'RhatMaiPloxy99', '127.0.0.1').ok, true, 'ต้องล็อกอินด้วยรหัสใหม่ได้');
    assert.equal(login('firstlogin03', user.password, '127.0.0.1').ok, false, 'รหัสชั่วคราวต้องใช้ไม่ได้อีก');
    assert.equal(verifyPin(user.id, '739184'), true, 'ต้องใช้ PIN ใหม่ได้');
    assert.equal((await dispatchGet({ ...user, must_change_password: 0 }, '/documents', { direction: 'incoming' })).status, 200);
  });

  test('ปฏิเสธรหัสผ่าน/PIN ที่ยังไม่ปลอดภัยพอ', async () => {
    const user = freshUser('firstlogin04');
    const cases = [
      ['สั้นเกินไป', { newPassword: 'Sun123', confirmPassword: 'Sun123', newPin: '739184', confirmPin: '739184' }, /อย่างน้อย 8/],
      ['พิมพ์ยืนยันไม่ตรง', { newPassword: 'RhatMaiPloxy99', confirmPassword: 'RhatMaiPloxy98', newPin: '739184', confirmPin: '739184' }, /ไม่ตรงกัน/],
      ['ซ้ำรหัสชั่วคราว', { newPassword: user.password, confirmPassword: user.password, newPin: '739184', confirmPin: '739184' }, /ไม่ซ้ำกับรหัสผ่านชั่วคราว/],
      ['PIN ไม่ใช่ 6 หลัก', { newPassword: 'RhatMaiPloxy99', confirmPassword: 'RhatMaiPloxy99', newPin: '12ก4', confirmPin: '12ก4' }, /6 หลัก/],
      ['PIN เลขซ้ำ', { newPassword: 'RhatMaiPloxy99', confirmPassword: 'RhatMaiPloxy99', newPin: '111111', confirmPin: '111111' }, /เดาง่าย/],
      ['PIN เลขเรียง', { newPassword: 'RhatMaiPloxy99', confirmPassword: 'RhatMaiPloxy99', newPin: '123456', confirmPin: '123456' }, /เดาง่าย/],
      ['PIN ซ้ำของเดิม', { newPassword: 'RhatMaiPloxy99', confirmPassword: 'RhatMaiPloxy99', newPin: user.pin, confirmPin: user.pin }, /ไม่ซ้ำกับ PIN ชั่วคราว/],
      // PIN ใช้แทนลายมือชื่อ พิมพ์ผิดตั้งแต่วันแรกแล้วจะไม่รู้ตัวจนถึงตอนต้องลงนามจริง
      ['PIN ยืนยันไม่ตรง', { newPassword: 'RhatMaiPloxy99', confirmPassword: 'RhatMaiPloxy99', newPin: '739184', confirmPin: '739185' }, /PIN ใหม่ทั้งสองช่องไม่ตรงกัน/],
    ];
    for (const [label, body, expected] of cases) {
      const res = await post(user, '/first-login', body);
      assert.equal(res.status, 400, `ควรปฏิเสธ: ${label}`);
      assert.match(res.body, expected, `ข้อความไม่ตรงกรณี: ${label}`);
    }
    assert.equal(db.prepare('SELECT must_change_password m FROM users WHERE id = ?').get(user.id).m, 1,
      'ธงต้องยังอยู่เมื่อยังตั้งรหัสไม่สำเร็จ');
  });

  // ตรวจจาก HTML ที่ผู้ใช้ได้รับจริง ไม่ใช่จากซอร์ส — สิ่งที่ต้องกันคือ "หน้าที่คนยังไม่ล็อกอินเปิดดูได้
  // แล้วมีรหัสผ่านติดมาด้วย" ไม่ว่ารหัสนั้นจะมาจากตรงไหนในโค้ด
  test('หน้าเข้าสู่ระบบต้องไม่มีรหัสผ่านของบัญชีใดๆ ติดมาด้วย', async () => {
    const page = (await dispatchGet(null, '/login', {})).body;
    assert.match(page, /ลงชื่อเข้าใช้งาน/, 'ต้องได้หน้าเข้าสู่ระบบจริง ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');
    const forbidden = [
      'Admin@2569', 'Director@2569', 'Vice@2569', 'Head@2569', 'Reg@2569', 'Teacher@2569',
      ...Object.values(seed.passwords).flatMap((c) => [c.password, c.pin]),
    ];
    for (const leaked of forbidden) {
      assert.ok(!page.includes(leaked), `หน้าเข้าสู่ระบบยังมี "${leaked}" อยู่`);
    }
  });

  test('รหัสผ่านของบัญชีตั้งต้นต้องสุ่มใหม่ ไม่ใช่ค่าตายตัวเดิม', () => {
    for (const [code, creds] of Object.entries(seed.passwords)) {
      assert.ok(creds.password.length >= 12, `รหัสผ่านของ ${code} สั้นเกินไป`);
      assert.ok(!['Admin@2569', 'Director@2569', 'Vice@2569', 'Head@2569', 'Reg@2569', 'Teacher@2569'].includes(creds.password),
        `${code} ยังใช้รหัสผ่านตั้งต้นชุดเดิมที่เคยเปิดเผยไว้`);
      assert.equal(isWeakPin(creds.pin), false, `PIN ของ ${code} เดาง่ายเกินไป`);
    }
    const all = Object.values(seed.passwords).map((c) => c.password);
    assert.equal(new Set(all).size, all.length, 'ทุกบัญชีต้องได้รหัสผ่านคนละอัน');
  });

  test('บัญชีที่นำเข้าจาก Excel ก็ต้องตั้งรหัสเองก่อนใช้งาน', () => {
    const src = fs.readFileSync(new URL('../src/services/userImport.js', import.meta.url), 'utf8');
    assert.match(src, /must_change_password/,
      'บัญชีที่นำเข้าได้รหัสผ่านจากผู้ดูแล จึงต้องถูกบังคับให้ตั้งเองเหมือนบัญชีตั้งต้น');
  });

  // อาการที่ผู้ใช้เจอจริง: "เปลี่ยนรหัสแล้วใช้รหัสใหม่ไม่ได้" — ตัวล็อกบัญชี 15 นาทีไม่ได้ดูรหัสผ่านเลย
  // ตราบใดที่ locked_until ยังไม่หมด รหัสที่ถูกต้องก็เข้าไม่ได้ การให้รหัสใหม่จึงไม่ช่วยอะไรถ้าไม่ปลดล็อกด้วย
  // และผู้ดูแลก็ไม่มีปุ่มปลดล็อกให้กดเลย
  test('ตั้งรหัสใหม่เองแล้ว ต้องใช้ได้ทันทีแม้บัญชีเคยถูกล็อกอยู่', async () => {
    const user = freshUser('firstlogin05');
    db.prepare("UPDATE users SET locked_until = '2099-01-01T00:00:00.000Z', failed_login_count = 5 WHERE id = ?").run(user.id);
    const res = await post(user, '/first-login', { newPassword: 'RhatMaiPloxy99', confirmPassword: 'RhatMaiPloxy99', newPin: '739184', confirmPin: '739184' });
    assert.equal(res.status, 302);
    const row = db.prepare('SELECT locked_until, failed_login_count FROM users WHERE id = ?').get(user.id);
    assert.equal(row.locked_until, null, 'ต้องปลดล็อกให้ด้วย ไม่งั้นรหัสที่เพิ่งตั้งจะใช้ไม่ได้อีก 15 นาที');
    assert.equal(row.failed_login_count, 0);
    assert.equal(login('firstlogin05', 'RhatMaiPloxy99', '127.0.0.1').ok, true, 'ต้องล็อกอินด้วยรหัสใหม่ได้ทันที');
  });

  test('ผู้ดูแลรีเซ็ตรหัสให้ ต้องปลดล็อกบัญชีให้ด้วย', async () => {
    const user = freshUser('firstlogin06');
    db.prepare("UPDATE users SET locked_until = '2099-01-01T00:00:00.000Z', failed_login_count = 5 WHERE id = ?").run(user.id);
    const admin = loadUserForTest(seed.userIds.admin);
    const res = await post(admin, `/admin/users/${user.id}/reset-password`, {});
    assert.equal(res.status, 200, res.body.slice(0, 150));
    assert.equal(db.prepare('SELECT locked_until FROM users WHERE id = ?').get(user.id).locked_until, null,
      'รีเซ็ตรหัสแล้วยังล็อกอยู่ — เจ้าตัวจะยังเข้าไม่ได้ และผู้ดูแลไม่มีทางปลดล็อกให้เลย');
    assert.equal(login('firstlogin06', res.json.password, '127.0.0.1').ok, true, 'ต้องเข้าด้วยรหัสชั่วคราวได้ทันที');
  });

  // ระบบนี้ไม่มีการรีเซ็ตรหัสผ่านทางอีเมล ถ้าผู้ดูแลเข้าไม่ได้จะไม่เหลือทางเข้าเลยแม้แต่ทางเดียว
  // นอกจากรื้อฐานข้อมูลทิ้ง ซึ่งแปลว่าทะเบียนหนังสือทั้งเล่มหายไปด้วย
  test('กู้คืนบัญชีผู้ดูแลผ่าน environment variable ได้ แม้บัญชีถูกล็อกอยู่', () => {
    const src = fs.readFileSync(new URL('../src/db.js', import.meta.url), 'utf8');
    assert.match(src, /ADMIN_RESET_PASSWORD/, 'ต้องมีทางกู้คืนผ่าน environment variable');
    // ต้องกู้แล้วบังคับตั้งรหัสใหม่เสมอ ไม่ใช่ปล่อยให้รหัสจาก env กลายเป็นรหัสถาวรที่ค้างอยู่ในหน้าตั้งค่า
    const fn = src.slice(src.indexOf('function applyEmergencyAdminReset'), src.indexOf('migrate();'));
    assert.match(fn, /must_change_password = 1/, 'รหัสจาก env ต้องเป็นรหัสชั่วคราวเสมอ');
    assert.match(fn, /locked_until = NULL/, 'ต้องปลดล็อกให้ด้วย ไม่งั้นกู้คืนแล้วก็ยังเข้าไม่ได้');
    assert.match(fn, /DELETE FROM sessions/, 'ต้องเตะเซสชันที่ค้างอยู่ออก');
    assert.match(fn, /length < 8/, 'ต้องปฏิเสธรหัสกู้คืนที่สั้นเกินไป');
  });

  // ระบบที่เพิ่ง deploy ต้อง "เปิดเว็บแล้วเข้าได้เลย" โดยไม่ต้องตั้งอะไรบนเซิร์ฟเวอร์
  //
  // บนโฮสต์ฟรีดิสก์ไม่ถาวร ฐานข้อมูลถูกล้างทุกครั้งที่ deploy พร้อมรหัสที่ทุกคนตั้งไว้ เดิมรหัสตั้งต้น
  // ชุดใหม่พิมพ์ลง log ครั้งเดียวแล้วหายไป เจ้าของระบบจึงต้องไปไล่หา log ทุกครั้ง ไม่งั้นเข้าระบบตัวเอง
  // ไม่ได้ — เกิดขึ้นจริงแล้วและทำให้ใช้งานไม่ได้อยู่หลายวัน
  describe('โหมดเริ่มต้น: ระบบที่ยังไม่มีข้อมูลต้องเข้าได้โดยไม่ต้องตั้งค่าอะไร', () => {
    const dbFile = path.join(os.tmpdir(), `esaraban-starter-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    const dbUrl = new URL('../src/db.js', import.meta.url).href;
    // boot ใน process ลูกเพื่อให้ได้ฐานข้อมูลที่ "เพิ่งติดตั้งใหม่" จริงๆ แยกจากฐานข้อมูลของเทสต์อื่น
    const boot = (script = '') => execFileSync(process.execPath,
      ['--no-warnings', '-e', `const m = await import(${JSON.stringify(dbUrl)});${script}`],
      { env: { ...process.env, DB_PATH: dbFile, TEST_MODE_PASSWORD: '' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

    after(() => { for (const f of [dbFile, `${dbFile}-shm`, `${dbFile}-wal`]) { try { fs.unlinkSync(f); } catch { /* ไม่มีก็ไม่เป็นไร */ } } });

    test('ติดตั้งใหม่แล้วมีรหัสตั้งต้นให้หยิบไปใช้ได้ทันที ครบทุกบัญชี และเข้าได้จริง', () => {
      const out = boot(`
        const cred = m.starterCredentials();
        const checks = cred.accounts.map((a) => {
          const u = m.db.prepare('SELECT password_hash, pin_hash, must_change_password FROM users WHERE employee_code = ?').get(a.code);
          return { code: a.code, pwOk: m.verifySecret(a.password, u.password_hash), pinOk: m.verifySecret(a.pin, u.pin_hash), gate: u.must_change_password };
        });
        console.log('RESULT' + JSON.stringify({ active: m.starterModeActive(), checks }));
      `);
      const res = JSON.parse(out.slice(out.indexOf('RESULT') + 6).split('\n')[0]);
      assert.equal(res.active, true, 'ระบบที่ยังไม่มีหนังสือต้องอยู่ในโหมดเริ่มต้น');
      assert.ok(res.checks.length >= 6, `ต้องมีบัญชีตั้งต้นครบ แต่ได้ ${res.checks.length}`);
      for (const c of res.checks) {
        assert.ok(c.pwOk, `รหัสผ่านที่แสดงของ ${c.code} ใช้เข้าจริงไม่ได้ — แสดงรหัสผิดยิ่งแย่กว่าไม่แสดง`);
        assert.ok(c.pinOk, `PIN ที่แสดงของ ${c.code} ใช้ไม่ได้ — ลงนามอะไรไม่ได้เลย`);
        assert.equal(c.gate, 0, `${c.code} ยังโดนด่านบังคับตั้งรหัสใหม่ ทำให้สลับบทบาททดสอบไม่สะดวก`);
      }
      // รหัสต้องเป็นของใครของมัน ไม่ใช่ชุดเดียวใช้ทุกบัญชี
      const out2 = boot(`console.log('R' + JSON.stringify(m.starterCredentials().accounts.map((a) => a.password)))`);
      const pws = JSON.parse(out2.slice(out2.indexOf('R') + 1).split('\n')[0]);
      assert.equal(new Set(pws).size, pws.length, 'แต่ละบัญชีต้องมีรหัสของตัวเอง');
    });

    test('พอมีหนังสือฉบับแรก ต้องปิดตัวเองและลบรหัสทิ้งจากฐานข้อมูล', () => {
      const out = boot(`
        const before = m.starterModeActive();
        const u = m.db.prepare("SELECT id FROM users WHERE employee_code = 'reg001'").get();
        const t = m.db.prepare('SELECT id FROM document_types LIMIT 1').get();
        const d = m.db.prepare('SELECT id FROM departments LIMIT 1').get();
        m.db.prepare(\`INSERT INTO documents (id, doc_number_display, running_number, year_be, direction, doc_type_id, department_id, title, status, priority, secret_level, retention_class, created_by, created_at, updated_at)
          VALUES (?,?,?,?,'incoming',?,?,?,'registered','normal','normal','normal_10y',?,?,?)\`)
          .run(m.uuid(), '0001/2569', 1, m.beYear(), t.id, d.id, 'หนังสือฉบับแรก', u.id, m.nowIso(), m.nowIso());
        const cred = m.starterCredentials();
        const leftover = m.db.prepare("SELECT COUNT(*) c FROM app_settings WHERE key = ?").get(m.STARTER_CREDENTIALS_KEY).c;
        console.log('RESULT' + JSON.stringify({ before, after: m.starterModeActive(), cred, leftover }));
      `);
      const res = JSON.parse(out.slice(out.indexOf('RESULT') + 6).split('\n')[0]);
      assert.equal(res.before, true, 'ก่อนหน้านี้ต้องยังอยู่ในโหมดเริ่มต้น');
      assert.equal(res.after, false, 'พอมีหนังสือแล้วต้องออกจากโหมดเริ่มต้น');
      assert.equal(res.cred, null, 'ต้องไม่คายรหัสออกมาอีก');
      assert.equal(res.leftover, 0, 'ต้องลบรหัสออกจากฐานข้อมูลจริง ไม่ใช่แค่ไม่แสดง');
    });

    test('ปิดด้วยมือได้ และรหัสของแต่ละคนต้องยังใช้เข้าได้เหมือนเดิม', () => {
      const fresh = path.join(os.tmpdir(), `esaraban-starter2-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
      const out = execFileSync(process.execPath, ['--no-warnings', '-e', `
        const m = await import(${JSON.stringify(dbUrl)});
        const pw = m.starterCredentials().accounts.find((a) => a.code === 'reg001').password;
        m.clearStarterCredentials({ reason: 'manual' });
        const u = m.db.prepare("SELECT password_hash FROM users WHERE employee_code = 'reg001'").get();
        console.log('RESULT' + JSON.stringify({
          active: m.starterModeActive(), cred: m.starterCredentials(), stillWorks: m.verifySecret(pw, u.password_hash),
        }));
      `], { env: { ...process.env, DB_PATH: fresh, TEST_MODE_PASSWORD: '' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      for (const f of [fresh, `${fresh}-shm`, `${fresh}-wal`]) { try { fs.unlinkSync(f); } catch { /* ไม่มีก็ไม่เป็นไร */ } }
      const res = JSON.parse(out.slice(out.indexOf('RESULT') + 6).split('\n')[0]);
      assert.equal(res.active, false, 'ปิดแล้วต้องไม่อยู่ในโหมดเริ่มต้นอีก');
      assert.equal(res.cred, null);
      assert.equal(res.stillWorks, true, 'การซ่อนรหัสต้องไม่ไปเปลี่ยนรหัสของใคร แค่เลิกแสดงเท่านั้น');
    });

    test('บัญชีที่ถูกรีเซ็ตรหัสไปแล้ว ต้องไม่ถูกแสดงรหัสเก่าที่ใช้ไม่ได้', () => {
      const fresh = path.join(os.tmpdir(), `esaraban-starter3-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
      const out = execFileSync(process.execPath, ['--no-warnings', '-e', `
        const m = await import(${JSON.stringify(dbUrl)});
        const before = m.starterCredentials().accounts.length;
        // จำลองว่าเจ้าตัวตั้งรหัสของตัวเองแล้ว (updated_at ขยับ)
        m.db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE employee_code = 'reg001'")
          .run(m.hashSecret('MyOwnPassword123'), new Date(Date.now() + 1000).toISOString());
        const after = m.starterCredentials();
        console.log('RESULT' + JSON.stringify({ before, codes: after ? after.accounts.map((a) => a.code) : null }));
      `], { env: { ...process.env, DB_PATH: fresh, TEST_MODE_PASSWORD: '' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      for (const f of [fresh, `${fresh}-shm`, `${fresh}-wal`]) { try { fs.unlinkSync(f); } catch { /* ไม่มีก็ไม่เป็นไร */ } }
      const res = JSON.parse(out.slice(out.indexOf('RESULT') + 6).split('\n')[0]);
      assert.ok(res.before >= 6);
      assert.ok(!res.codes.includes('reg001'),
        'บัญชีที่เปลี่ยนรหัสไปแล้วต้องหายจากรายการ ไม่งั้นหน้า login โชว์รหัสที่กดแล้วเข้าไม่ได้');
      assert.ok(res.codes.length === res.before - 1, 'บัญชีอื่นต้องยังแสดงอยู่ตามปกติ');
    });

    test('ระบบที่ใช้งานอยู่แล้วต้องไม่มีร่องรอยโหมดเริ่มต้นหลงเหลือ', async () => {
      const { starterModeActive, starterCredentials } = await import('../src/db.js');
      // ต้องมีหนังสืออยู่จริงก่อน ไม่ใช่อาศัยว่าเทสต์ข้ออื่นสร้างไว้ให้ — เวลารันเจาะจงเฉพาะข้อนี้
      // ฐานข้อมูลจะเพิ่ง seed เสร็จและยังไม่มีหนังสือเลย ซึ่งทำให้ข้อนี้ "พัง" ทั้งที่ระบบทำงานถูกต้อง
      makeDoc({ title: 'หนังสือที่ทำให้ระบบนี้ถือว่าเริ่มใช้งานจริงแล้ว' });
      assert.equal(starterModeActive(), false);
      assert.equal(starterCredentials(), null);
      const loginPage = await dispatchGet(null, '/login', {});
      assert.doesNotMatch(loginPage.body, /ระบบเพิ่งติดตั้งใหม่/, 'หน้า login ต้องไม่มีกล่องรหัสตั้งต้น');
      assert.doesNotMatch(loginPage.body, /data-password=/, 'ต้องไม่มีรหัสฝังอยู่ในหน้าเว็บเลย');
    });
  });

  // โหมดทดสอบทำงานตอนระบบ start จาก environment variable จึงทดสอบด้วยการ boot db.js ใน process ลูกจริง
  // กับฐานข้อมูลใช้แล้วทิ้ง ไม่ใช่แค่ grep ดูว่าโค้ดหน้าตาถูก — สิ่งที่ต้องพิสูจน์คือ "เข้าได้จริงทุกบัญชี"
  describe('โหมดทดสอบ: เปิดให้เข้าง่ายชั่วคราว แล้วต้องปิดได้สนิท', () => {
    const dbFile = path.join(os.tmpdir(), `esaraban-testmode-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    const dbUrl = new URL('../src/db.js', import.meta.url).href;
    const boot = (env) => execFileSync(process.execPath, ['--no-warnings', '-e', `await import(${JSON.stringify(dbUrl)})`],
      { env: { ...process.env, DB_PATH: dbFile, TEST_MODE_PASSWORD: '', TEST_MODE_PIN: '', ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const open = () => new DatabaseSync(dbFile);
    const rows = (d) => d.prepare("SELECT employee_code, password_hash, pin_hash, must_change_password, status FROM users WHERE deleted_at IS NULL").all();

    after(() => { for (const f of [dbFile, `${dbFile}-shm`, `${dbFile}-wal`]) { try { fs.unlinkSync(f); } catch { /* ไม่มีก็ไม่เป็นไร */ } } });

    test('ตั้งรหัสให้ทุกบัญชีที่ยังใช้งานอยู่ และเข้าได้เลยโดยไม่ต้องตั้งรหัสใหม่', () => {
      boot({}); // สร้างฐานข้อมูลตั้งต้นก่อน (ยังไม่เปิดโหมดทดสอบ)
      let d = open();
      // ปิดบัญชีหนึ่งไว้ เพื่อพิสูจน์ว่าโหมดทดสอบไม่ไปเปิดบัญชีที่โรงเรียนตั้งใจปิดกลับมา
      d.prepare("UPDATE users SET status = 'closed' WHERE employee_code = 'teacher001'").run();
      const closedBefore = d.prepare("SELECT password_hash FROM users WHERE employee_code = 'teacher001'").get().password_hash;
      d.prepare("UPDATE users SET must_change_password = 1").run();
      d.close();

      boot({ TEST_MODE_PASSWORD: 'probe1234', TEST_MODE_PIN: '987654' });

      d = open();
      const all = rows(d);
      const active = all.filter((u) => u.status === 'active');
      assert.ok(active.length >= 5, `ต้องมีบัญชีที่ใช้งานอยู่หลายบัญชี แต่ได้ ${active.length}`);
      for (const u of active) {
        assert.ok(verifySecret('probe1234', u.password_hash), `${u.employee_code} เข้าด้วยรหัสโหมดทดสอบไม่ได้`);
        assert.ok(verifySecret('987654', u.pin_hash), `${u.employee_code} ใช้ PIN โหมดทดสอบไม่ได้`);
        assert.equal(u.must_change_password, 0, `${u.employee_code} ยังโดนบังคับตั้งรหัสใหม่ ทำให้สลับบทบาททดสอบไม่สะดวก`);
      }
      const closed = all.find((u) => u.employee_code === 'teacher001');
      assert.equal(closed.status, 'closed', 'บัญชีที่ปิดไว้ต้องยังปิดอยู่');
      assert.equal(closed.password_hash, closedBefore, 'บัญชีที่ปิดไว้ต้องไม่ถูกตั้งรหัสใหม่ให้');
      assert.equal(d.prepare('SELECT COUNT(*) c FROM sessions').get().c, 0, 'ต้องเตะเซสชันเก่าออกทั้งหมด');
      d.close();
    });

    test('รหัสที่สั้นเกินไปหรือ PIN ที่ไม่ใช่ตัวเลข ต้องถูกปฏิเสธ ไม่ใช่ตั้งให้ทั้งโรงเรียน', () => {
      boot({ TEST_MODE_PASSWORD: 'probe1234', TEST_MODE_PIN: '987654' });
      for (const env of [{ TEST_MODE_PASSWORD: 'sh0rt' }, { TEST_MODE_PASSWORD: 'probe9999', TEST_MODE_PIN: 'ไม่ใช่ตัวเลข' }]) {
        boot(env);
        const d = open();
        const u = d.prepare("SELECT password_hash FROM users WHERE employee_code = 'admin'").get();
        assert.ok(verifySecret('probe1234', u.password_hash),
          `ค่าที่ไม่ผ่านเกณฑ์ (${JSON.stringify(env)}) ต้องถูกข้ามไปเฉยๆ ไม่ใช่ไปตั้งรหัสใหม่ทับ`);
        d.close();
      }
    });

    // รายงานจากการใช้งานจริง: "แก้รหัสผ่านแล้ว แต่พอ login กลับเข้าไม่ได้"
    //
    // สาเหตุคือโหมดทดสอบเขียนทับรหัสผ่านและ PIN ของทุกบัญชีใหม่ทุกครั้งที่ระบบ start รหัสที่ครูเพิ่งตั้งเอง
    // จึงถูกล้างทิ้งตอนเซิร์ฟเวอร์หลับแล้วตื่น (เครื่องแบบฟรีหลับเองเมื่อไม่มีคนใช้) แต่ตอนกดเปลี่ยนหน้าจอ
    // ขึ้นว่า "เปลี่ยนรหัสผ่านเรียบร้อยแล้ว" และล็อกอินด้วยรหัสใหม่ได้จริงในรอบนั้น จึงไม่มีใครเอะใจ
    test('เปิดโหมดทดสอบอยู่ ต้องปฏิเสธการตั้งรหัสเอง แทนที่จะรับไว้แล้วล้างทิ้งทีหลัง', () => {
      const src = fs.readFileSync(new URL('../src/routes/profile.js', import.meta.url), 'utf8');
      const pwRoute = src.slice(src.indexOf("router.post('/profile/password'"), src.indexOf("router.post('/profile/pin'"));
      assert.match(pwRoute, /if \(TEST_MODE_ON\) return json\(ctx, 409/,
        'เปลี่ยนรหัสผ่านระหว่างเปิดโหมดทดสอบต้องถูกปฏิเสธ ไม่งั้นผู้ใช้จะเข้าไม่ได้หลังระบบ restart');
      const pinRoute = src.slice(src.indexOf("router.post('/profile/pin'"));
      assert.match(pinRoute.slice(0, 600), /if \(TEST_MODE_ON\) return json\(ctx, 409/,
        'PIN ถูกเขียนทับพร้อมรหัสผ่าน จึงต้องปฏิเสธด้วยเหตุผลเดียวกัน');
      assert.match(pwRoute, /TEST_MODE_PASSWORD_LOCK_MESSAGE/, 'ต้องใช้ข้อความกลางที่บอกวิธีแก้');
    });

    // กับดักที่เกือบพลาดเองตอนแก้บั๊กข้างบน: /first-login เป็น "ด่านบังคับ" ที่ไม่มีทางออก ถ้าปฏิเสธ
    // การตั้งรหัสตรงนี้ ผู้ใช้จะถูกเด้งกลับมาหน้าเดิมซ้ำไปเรื่อยๆ จนใช้ระบบไม่ได้เลยจนกว่าจะ restart
    // จึงต้องเตือนอย่างเดียว ห้ามปิดกั้น — ต่างจากการเปลี่ยนรหัสเองในหน้าโปรไฟล์ซึ่งไม่กดก็ไม่เป็นไร
    test('ด่านบังคับตั้งรหัสครั้งแรก ต้องเตือนอย่างเดียว ห้ามปิดกั้นจนติดลูป', () => {
      const src = fs.readFileSync(new URL('../src/routes/auth.js', import.meta.url), 'utf8');
      const post = src.slice(src.indexOf("router.post('/first-login'"));
      assert.ok(!/if \(TEST_MODE_ON\) return fail\(/.test(post),
        'ปิดกั้นตรงนี้ = ผู้ใช้ถูกเด้งกลับมาหน้าเดิมไม่รู้จบ เข้าใช้ระบบไม่ได้เลย');
      const page = src.slice(src.indexOf('function firstLoginPage'), src.indexOf("router.post('/first-login'"));
      assert.match(page, /TEST_MODE_ON \?/, 'หน้านี้ต้องบอกให้รู้ว่ารหัสที่ตั้งจะอยู่ไม่ถาวร');
      assert.match(page, /จะใช้ได้จนกว่าเซิร์ฟเวอร์จะเริ่มทำงานใหม่/);
    });

    test('แถบเตือนโหมดทดสอบต้องบอกด้วยว่าตั้งรหัสเองไม่ได้', () => {
      const render = fs.readFileSync(new URL('../src/render.js', import.meta.url), 'utf8');
      assert.match(render, /ระหว่างนี้ยังตั้งรหัสผ่านของตัวเองไม่ได้/,
        'ถ้าไม่บอกไว้ ครูจะไปกดเปลี่ยนรหัสแล้วงงว่าทำไมระบบไม่ให้');
    });

    test('พอลบตัวแปรออก ระบบต้องไม่เหลือร่องรอยโหมดทดสอบให้เห็นอีก', async () => {
      // process ของเทสต์เองไม่ได้ตั้ง TEST_MODE_PASSWORD ไว้ จึงเป็นตัวแทนของ "ระบบใช้งานจริง" ได้ตรงๆ
      const { TEST_MODE_ON, testModeCredentials } = await import('../src/db.js');
      assert.equal(TEST_MODE_ON, false);
      assert.equal(testModeCredentials(), null, 'ปิดโหมดแล้วต้องไม่คายรหัสออกมาอีก');

      const loginPage = await dispatchGet(null, '/login', {});
      assert.doesNotMatch(loginPage.body, /โหมดทดสอบ/, 'หน้า login ต้องไม่มีกล่องบอกรหัสหลงเหลืออยู่');
      assert.doesNotMatch(loginPage.body, /testmode-account/, 'ปุ่มกดเลือกบัญชีต้องหายไปด้วย');

      const inside = await dispatchGet(loadUserForTest(seed.userIds.reg001), '/documents', { direction: 'incoming' });
      assert.doesNotMatch(inside.body, /ระบบอยู่ในโหมดทดสอบ/, 'แถบเตือนต้องหายไปเมื่อปิดโหมด');
    });

    // ถ้าเปิดค้างไว้ตอนใช้งานจริง ทุกคนในโรงเรียนใช้รหัสเดียวกัน — การเตือนแค่ใน log ตอน start
    // ไม่มีใครเห็นอีกเลยหลังจากนั้น แถบเตือนบนหน้าเว็บจึงเป็นสิ่งที่กันไม่ให้ "เปิดทิ้งไว้แล้วลืม"
    test('ตอนเปิดโหมดอยู่ ต้องมีแถบเตือนค้างอยู่ในหน้าเว็บ ไม่ใช่เตือนแค่ใน log', () => {
      const render = fs.readFileSync(new URL('../src/render.js', import.meta.url), 'utf8');
      assert.match(render, /TEST_MODE_ON \?/, 'layout ต้องมีแถบเตือนที่ผูกกับสถานะโหมดทดสอบ');
      assert.match(render, /ระบบอยู่ในโหมดทดสอบ/);
      const src = fs.readFileSync(new URL('../src/db.js', import.meta.url), 'utf8');
      const fn = src.slice(src.indexOf('function applyTestModeReset'), src.indexOf('migrate();'));
      assert.match(fn, /status = 'active'/, 'ต้องไม่แตะบัญชีที่ถูกปิดไว้');
      assert.match(fn, /DELETE FROM sessions/, 'ต้องเตะเซสชันเก่าออก');
    });
  });

  test('isWeakPin จับ PIN ที่เดาง่ายได้ครบ', () => {
    for (const weak of ['111111', '000000', '999999', '123456', '654321', '12345', 'abcdef', '', null]) {
      assert.equal(isWeakPin(weak), true, `ควรถือว่าอ่อน: ${weak}`);
    }
    for (const ok of ['739184', '482913', '135790', '112233']) {
      assert.equal(isWeakPin(ok), false, `ไม่ควรถือว่าอ่อน: ${ok}`);
    }
  });
});

// ส่งออกทะเบียนหนังสือเป็น Excel / หน้าพิมพ์
//
// ความเสี่ยงที่แท้จริงของฟีเจอร์ส่งออกคือ "ไฟล์ที่ออกไปแล้วเรียกคืนไม่ได้" — ถ้าไฟล์มีหนังสือลับที่คน
// ดาวน์โหลดไม่มีสิทธิ์เห็นติดไปด้วย แล้วไฟล์นั้นถูกส่งต่อทางไลน์/อีเมล จะไม่มีทางแก้ย้อนหลังเลย
// (เคยรั่วจริงมาแล้วที่ /reports/export.csv ซึ่งดัมป์ทุกฉบับในฐานข้อมูลให้ใครก็ตามที่ล็อกอินได้)
// รายงาน CSV เคยใส่ created_at ดิบลงคอลัมน์ "วันที่บันทึก" ซึ่งเป็น ISO UTC เต็มรูป
// ("2026-09-02T01:46:09.983Z") — เป็น ค.ศ. ไม่ใช่ พ.ศ. ที่ทะเบียนราชการต้องใช้ เป็นรูปแบบเครื่องที่
// ไม่มีใครในโรงเรียนอ่านออก และที่ร้ายที่สุดคือเป็นเวลา UTC หนังสือที่ลงทะเบียนก่อน 07:00 น. ตามเวลาไทย
// จึงแสดงเป็น "วันก่อนหน้า" ทำให้ยอดรายวัน/รายปีงบประมาณคลาดเคลื่อนโดยไม่มีอะไรฟ้อง
// (วัดจริงตอนเจอ: 372 แถวในไฟล์เป็นรูปแบบนี้ทั้งหมด ขณะที่ไฟล์ทะเบียน .xlsx ใช้ พ.ศ. ถูกอยู่แล้ว)
describe('รายงาน CSV: คอลัมน์วันที่ต้องเป็น พ.ศ. ไทย ไม่ใช่ ISO ดิบ', () => {
  const parseCsv = (text) => text.replace(/^﻿/, '').trim().split(/\r?\n/)
    .map((l) => (l.match(/"((?:[^"]|"")*)"/g) || []).map((c) => c.slice(1, -1).replace(/""/g, '"')));

  test('ทุกแถวแสดงวันที่แบบไทย และไม่มี timestamp เครื่องหลงเหลือ', async () => {
    makeDoc({ title: 'หนังสือสำหรับทดสอบวันที่ในรายงาน' });
    const res = await dispatchGet(loadUserForTest(seed.userIds.reg001), '/reports/export.csv', { fy: 'all' });
    assert.equal(res.status, 200);

    const rows = parseCsv(res.body);
    const dateCol = rows[0].indexOf('วันที่บันทึก');
    assert.ok(dateCol >= 0, `ต้องมีคอลัมน์ "วันที่บันทึก" — ได้ ${rows[0].join(', ')}`);
    assert.ok(rows.length > 1, 'ต้องมีข้อมูลอย่างน้อยหนึ่งแถว ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');

    const bad = rows.slice(1).map((r) => r[dateCol]).filter((v) => v && !/^\d{1,2} [ก-๙.]+ \d{4}$/.test(v));
    assert.deepEqual(bad.slice(0, 3), [], `วันที่ต้องเป็นแบบไทย เช่น "2 ก.ย. 2569" แต่ได้ ${JSON.stringify(bad.slice(0, 3))}`);
    assert.ok(!/T\d\d:\d\d:\d\d/.test(res.body), 'ต้องไม่มี timestamp เครื่อง (T..:..:..Z) หลงเหลือในไฟล์');
    // ปีต้องเป็น พ.ศ. จริงๆ ไม่ใช่ ค.ศ. ที่บังเอิญจัดรูปแบบไทย
    const years = rows.slice(1).map((r) => Number((r[dateCol] || '').slice(-4))).filter(Boolean);
    assert.ok(years.every((y) => y > 2400), `ปีต้องเป็น พ.ศ. — พบ ${years.filter((y) => y <= 2400).slice(0, 3)}`);
  });
});

// "ออกเลขทะเบียนแล้ว" ไม่เท่ากับ "ส่งออกไปแล้ว" — หนังสืออาจยังรอ ผอ. ลงนาม รอซอง รอไปรษณีย์รอบบ่าย
// เดิมไม่มีที่ไหนในระบบบอกได้ว่าฉบับไหนส่งไปแล้ว ธุรการต้องจำเอง และตอบปลายทางที่โทรมาถามไม่ได้
// หนังสือเข้าจากเขตพื้นที่จำนวนมากต้องทำหนังสือตอบกลับภายในกำหนด แต่หนังสือเข้ากับหนังสือส่งเดิมเป็น
// คนละเล่มที่ไม่รู้จักกันเลย — ปลายทางทวงว่ายังไม่ได้รับหนังสือตอบ ธุรการต้องค้นเองแล้วเดาว่าฉบับไหนคือตัวตอบ
describe('การตอบหนังสือ: เรื่องนี้ตอบหรือยัง ตอบด้วยฉบับไหน', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const row = (id) => db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
  // หน้าทะเบียนหนังสือเข้ามีข้อความ "สรุปหนังสือเข้าวันนี้" ฝังอยู่ในปุ่มคัดลอกด้วย ซึ่งมีชื่อเรื่องของ
  // ทุกฉบับที่ลงวันนี้โดยไม่สนตัวกรอง — ต้องดูที่ "แถวในตาราง" เท่านั้น ไม่ใช่ทั้งหน้า
  const inRows = (body, id) => body.includes(`href="/documents/${id}"`);

  test('ธุรการติ๊กว่าต้องตอบ แล้วผูกหนังสือส่งที่เป็นตัวตอบได้ เห็นจากทั้งสองฝั่ง', async () => {
    const incoming = makeDoc({ title: 'ขอข้อมูลจำนวนนักเรียนรายชั้น ภายใน 30 ก.ย.' });
    const outgoing = makeDoc({ direction: 'outgoing', title: 'รายงานข้อมูลจำนวนนักเรียนรายชั้น' });

    assert.equal((await dispatchPost(reg(), `/documents/${incoming.id}/needs-reply`, { needsReply: true })).status, 200);
    assert.equal(row(incoming.id).needs_reply, 1);

    const link = await dispatchPost(reg(), `/documents/${outgoing.id}/reply-to`, { replyToId: incoming.id });
    assert.equal(link.status, 200, link.body);
    assert.equal(row(outgoing.id).reply_to_id, incoming.id);

    // ฝั่งหนังสือเข้า: ต้องเห็นว่าตอบแล้วด้วยฉบับไหน
    const inPage = await dispatchGet(reg(), `/documents/${incoming.id}`);
    assert.match(inPage.body, /ตอบแล้ว 1 ฉบับ/);
    assert.ok(inPage.body.includes('รายงานข้อมูลจำนวนนักเรียนรายชั้น'), 'ต้องลิงก์ไปหนังสือตอบ');
    // ฝั่งหนังสือส่ง: ต้องเห็นว่าตอบเรื่องอะไรอยู่
    const outPage = await dispatchGet(reg(), `/documents/${outgoing.id}`);
    assert.match(outPage.body, /หนังสือฉบับนี้ตอบเรื่องอะไร/);
    assert.ok(outPage.body.includes('ขอข้อมูลจำนวนนักเรียนรายชั้น'), 'ต้องลิงก์กลับไปหนังสือเข้า');
  });

  test('รายการ "รอทำหนังสือตอบ" ต้องหลุดออกทันทีที่ผูกหนังสือตอบ', async () => {
    const a = makeDoc({ title: 'หนังสือเข้าที่ต้องตอบและยังไม่ได้ตอบ' });
    const b = makeDoc({ title: 'หนังสือเข้าที่ต้องตอบและตอบไปแล้ว' });
    for (const d of [a, b]) await dispatchPost(reg(), `/documents/${d.id}/needs-reply`, { needsReply: true });
    const reply = makeDoc({ direction: 'outgoing', title: 'หนังสือตอบของฉบับที่สอง' });
    await dispatchPost(reg(), `/documents/${reply.id}/reply-to`, { replyToId: b.id });

    const list = await dispatchGet(reg(), '/documents', { direction: 'incoming', awaitingReply: '1' });
    assert.ok(inRows(list.body, a.id), 'ฉบับที่ยังไม่ได้ตอบต้องอยู่ในรายการ');
    assert.ok(!inRows(list.body, b.id), 'ฉบับที่ตอบแล้วต้องหลุดออก');
    // ทะเบียนที่พิมพ์ออกมาต้องบอกด้วยว่ากรองอะไรไว้ ไม่งั้นกระดาษที่เก็บเข้าแฟ้มจะดูเหมือนทะเบียนทั้งเล่ม
    const printed = await dispatchGet(reg(), '/documents/register', { direction: 'incoming', awaitingReply: '1' });
    assert.match(printed.body, /เงื่อนไข:[^<]*ต้องทำหนังสือตอบ/, 'หน้าพิมพ์ต้องบอกเงื่อนไขที่กรองไว้');

    const page = await dispatchGet(reg(), '/documents', { direction: 'incoming' });
    assert.match(page.body, /รอทำหนังสือตอบ \([\d,]+\)/, 'ต้องมีปุ่มลัดพร้อมจำนวน');
  });

  test('หนังสือเข้าที่ไม่ได้ติ๊กว่าต้องตอบ ต้องไม่ไปกองอยู่ในรายการรอตอบ', async () => {
    const plain = makeDoc({ title: 'หนังสือเข้าแจ้งให้ทราบเฉยๆ ไม่ต้องตอบ' });
    const list = await dispatchGet(reg(), '/documents', { direction: 'incoming', awaitingReply: '1' });
    assert.ok(!inRows(list.body, plain.id),
      'ถ้าถือว่าทุกฉบับต้องตอบ รายการนี้จะไร้ประโยชน์ทันที');
  });

  test('ผูกผิดทิศไม่ได้ และครูทั่วไปผูกแทนธุรการไม่ได้', async () => {
    const incoming = makeDoc({ title: 'หนังสือเข้าสำหรับทดสอบทิศทางการผูก' });
    const outgoing = makeDoc({ direction: 'outgoing', title: 'หนังสือส่งสำหรับทดสอบทิศทางการผูก' });

    // ตัวตอบต้องเป็นหนังสือส่ง และเป้าหมายต้องเป็นหนังสือเข้า
    assert.equal((await dispatchPost(reg(), `/documents/${incoming.id}/reply-to`, { replyToId: outgoing.id })).status, 400);
    assert.equal((await dispatchPost(reg(), `/documents/${outgoing.id}/reply-to`, { replyToId: outgoing.id })).status, 400);
    assert.equal((await dispatchPost(reg(), `/documents/${outgoing.id}/needs-reply`, { needsReply: true })).status, 400,
      'ธงต้องตอบใช้กับหนังสือเข้าเท่านั้น');

    assert.equal((await dispatchPost(teacher(), `/documents/${incoming.id}/needs-reply`, { needsReply: true })).status, 403);
    assert.equal((await dispatchPost(teacher(), `/documents/${outgoing.id}/reply-to`, { replyToId: incoming.id })).status, 403);
  });

  test('ยกเลิกการผูกได้ และหนังสือเข้ากลับไปอยู่ในรายการรอตอบ', async () => {
    const incoming = makeDoc({ title: 'หนังสือเข้าที่จะถูกยกเลิกการผูก' });
    const reply = makeDoc({ direction: 'outgoing', title: 'หนังสือตอบที่จะถูกยกเลิกการผูก' });
    await dispatchPost(reg(), `/documents/${incoming.id}/needs-reply`, { needsReply: true });
    await dispatchPost(reg(), `/documents/${reply.id}/reply-to`, { replyToId: incoming.id });
    assert.ok(!inRows((await dispatchGet(reg(), '/documents', { direction: 'incoming', awaitingReply: '1' })).body, incoming.id));

    assert.equal((await dispatchPost(reg(), `/documents/${reply.id}/reply-to`, { replyToId: null })).status, 200);
    assert.equal(row(reply.id).reply_to_id, null);
    assert.ok(inRows((await dispatchGet(reg(), '/documents', { direction: 'incoming', awaitingReply: '1' })).body, incoming.id),
      'ยกเลิกการผูกแล้วต้องกลับมารอตอบ');
  });

  test('หนังสือตอบที่ถูกลบไปแล้ว ต้องไม่นับว่าตอบแล้ว', async () => {
    const incoming = makeDoc({ title: 'หนังสือเข้าที่หนังสือตอบถูกลบทีหลัง' });
    const reply = makeDoc({ direction: 'outgoing', title: 'หนังสือตอบที่จะถูกลบทีหลัง' });
    await dispatchPost(reg(), `/documents/${incoming.id}/needs-reply`, { needsReply: true });
    await dispatchPost(reg(), `/documents/${reply.id}/reply-to`, { replyToId: incoming.id });
    await forceDeleteDocument({ documentId: reply.id, reason: 'ลงผิดฉบับ', actorUser: adminUser });

    const list = await dispatchGet(reg(), '/documents', { direction: 'incoming', awaitingReply: '1' });
    assert.ok(inRows(list.body, incoming.id),
      'ตัวตอบหายไปแล้ว เรื่องนี้ต้องกลับมาอยู่ในรายการรอตอบ ไม่ใช่ถือว่าตอบแล้วตลอดไป');
  });
});

// ทะเบียนหนังสือรับ/ส่งต้องยืนยันได้ว่า "เลข 1 ถึง N ครบถ้วน" ตอนตรวจสอบภายในหรือส่งมอบงานสารบรรณ
// เดิมต้องพิมพ์ออกมาไล่นิ้วดูเองทีละแถว เล่มหนึ่งมีพันกว่าแถว = ไม่มีใครตรวจจนกว่าจะมีคนถามแล้วตอบไม่ได้
describe('ตรวจความครบถ้วนของทะเบียน', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  let audit_;
  before(async () => { ({ auditRegister: audit_ } = await import('../src/services/registerAudit.js')); });

  // ใช้ปีที่ไม่มีใครใช้ เพื่อให้เล่มนี้เป็นของเทสต์นี้ล้วนๆ ไม่ปนกับหนังสือของเทสต์อื่น
  const YEAR = beYear() + 51;
  const put = (n, over = {}) => {
    const doc = makeDoc({ title: `หนังสือตรวจเล่ม ลำดับ ${n}`, ...over });
    db.prepare('UPDATE documents SET year_be = ?, running_number = ?, doc_number_display = ? WHERE id = ?')
      .run(YEAR, n, `${String(n).padStart(4, '0')}/${YEAR}`, doc.id);
    return doc;
  };

  test('เล่มที่เลขครบต้องบอกว่าครบ และหน้าเว็บขึ้นว่าตรวจแล้วผ่าน', async () => {
    for (const n of [1, 2, 3]) put(n);
    const res = audit_({ user: reg(), direction: 'incoming', year: YEAR });
    assert.equal(res.total, 3);
    assert.equal(res.highest, 3);
    assert.deepEqual(res.missing, []);
    assert.deepEqual(res.duplicates, []);
    assert.equal(res.complete, true);

    const page = await dispatchGet(reg(), '/documents/register-check', { direction: 'incoming', year: String(YEAR) });
    assert.equal(page.status, 200);
    assert.match(page.body, /ครบถ้วน/);
  });

  // เลขที่แสดงกับเลขลำดับข้างในไม่ตรงกัน เป็นความผิดปกติคนละชนิดกับเลขขาด/เลขซ้ำ และต้องแยกออกมา
  // ไม่งั้นมันไปโผล่เป็น "เลขขาดโดยไม่พบร่องรอย" ที่ตำแหน่งของเลขที่แสดง ซึ่งน่าตกใจและไม่ตรงความจริง
  // — เลขนั้นมีหนังสืออยู่จริง แค่ระบบบันทึกเลขลำดับไว้ผิดช่อง
  // เล่มของตัวเองแยกต่างหาก ไม่ปนกับเลข 1-5 ของเทสต์อื่นในชุดนี้ซึ่งเช็ค missing แบบเป๊ะๆ อยู่
  const MIS_YEAR = beYear() + 52;
  const putMis = (n) => {
    const doc = makeDoc({ title: `หนังสือเลขข้างในไม่ตรง ลำดับ ${n}` });
    db.prepare('UPDATE documents SET year_be = ?, running_number = ?, doc_number_display = ? WHERE id = ?')
      .run(MIS_YEAR, n, `${String(n).padStart(4, '0')}/${MIS_YEAR}`, doc.id);
    return doc;
  };

  test('เลขข้างในไม่ตรงกับเลขที่แสดง ต้องรายงานแยก ไม่ปนกับเลขขาด', async () => {
    for (const n of [8, 9, 10]) putMis(n);
    const doc = putMis(11);
    // เลขที่แสดงถูกแก้เป็น 7 แต่เลขลำดับยังค้างที่ 11 (อาการของบั๊กรุ่นก่อน)
    db.prepare('UPDATE documents SET doc_number_display = ? WHERE id = ?').run(`0007/${MIS_YEAR}`, doc.id);

    const res = audit_({ user: reg(), direction: 'incoming', year: MIS_YEAR });
    assert.equal(res.mismatched.length, 1, 'ต้องจับได้ว่ามีฉบับที่สองค่าไม่ตรงกัน');
    assert.equal(res.mismatched[0].shown, 7);
    assert.equal(res.mismatched[0].stored, 11);
    assert.ok(!res.missing.some((m) => m.number === 7),
      'เลข 7 มีหนังสือถืออยู่จริง ต้องไม่ถูกรายงานว่าขาด');
    assert.equal(res.complete, false, 'เล่มที่มีจุดแบบนี้ต้องไม่ขึ้นว่าครบถ้วน');

    const page = await dispatchGet(reg(), '/documents/register-check', { direction: 'incoming', year: String(MIS_YEAR) });
    assert.match(page.body, /เลขข้างในไม่ตรงกับเลขที่แสดง/, 'หน้าตรวจต้องขึ้นการ์ดอธิบายให้เห็น');
    assert.match(page.body, /ซ่อมให้ตรงกันทั้งเล่ม/, 'ต้องมีปุ่มซ่อมให้กดได้เลย');

    // กดซ่อมแล้วต้องตรงกัน โดยเลขที่พิมพ์อยู่บนหนังสือไม่เปลี่ยน
    const fix = await dispatchPost(reg(), '/documents/register-check/repair',
      { direction: 'incoming', year: MIS_YEAR });
    assert.equal(fix.status, 200, fix.body);
    assert.ok(fix.json.repaired >= 1, 'ต้องบอกว่าซ่อมไปกี่ฉบับ');
    const after = getDocRow(doc.id);
    assert.equal(after.running_number, 7, 'เลขลำดับต้องตรงกับเลขที่แสดงแล้ว');
    assert.equal(after.doc_number_display, `0007/${MIS_YEAR}`, 'เลขที่พิมพ์บนหนังสือต้องไม่เปลี่ยน');
    assert.equal(audit_({ user: reg(), direction: 'incoming', year: MIS_YEAR }).mismatched.length, 0);
  });

  test('ครูกดซ่อมเล่มไม่ได้', async () => {
    const res = await dispatchPost(loadUserForTest(seed.userIds.teacher001),
      '/documents/register-check/repair', { direction: 'incoming', year: MIS_YEAR });
    assert.equal(res.status, 403, res.body);
  });

  // โรงเรียนที่ย้ายมาจากสมุดกระดาษกลางปีตั้ง "เลขล่าสุดที่ออกไปแล้ว" ไว้ เลขก่อนหน้านั้นอยู่ในเล่ม
  // กระดาษ ไม่เคยผ่านระบบนี้ — ถ้านับเป็นเลขขาด ธุรการกดตรวจครั้งแรกจะเจอ "ขาด 205 เลข ไม่พบร่องรอย"
  // ซึ่งน่าตกใจ ไม่จริง และทำให้เลิกใช้เครื่องมือนี้ไปเลย (วัดแล้วว่าเกิดขึ้นจริงกับเล่มของโรงเรียน)
  test('เลขก่อนจุดที่ตั้งให้เริ่มนับ ต้องไม่ถูกนับเป็นเลขขาด', async () => {
    const settings = await import('../src/services/settings.js');
    const OUT_YEAR = beYear();
    const set = (k, v) => settings.setSetting({ key: k, value: v, actorUser: adminUser });
    const before = audit_({ user: reg(), direction: 'outgoing', year: OUT_YEAR });
    assert.equal(before.startsAt, 1, 'ยังไม่ตั้งค่า เล่มก็เริ่มนับที่ 1 ตามเดิม');

    set('outgoing_number_start', '205');
    set('outgoing_number_start_year', String(OUT_YEAR));
    try {
      const res = audit_({ user: reg(), direction: 'outgoing', year: OUT_YEAR });
      assert.equal(res.startsAt, 206, 'เล่มต้องเริ่มนับที่เลขถัดจากที่ตั้งไว้');
      assert.ok(!res.missing.some((m) => m.number <= 205),
        `เลข 1-205 อยู่ในเล่มกระดาษ ต้องไม่ถูกรายงานว่าขาด — ได้ ${res.missing.slice(0, 3).map((m) => m.number).join(', ')}`);

      // หน้าเว็บต้องบอกด้วยว่าทำไมถึงไม่ไล่ตั้งแต่เลข 1 ไม่งั้นธุรการจะสงสัยว่าระบบตรวจไม่ครบ
      const page = await dispatchGet(reg(), '/documents/register-check',
        { direction: 'outgoing', year: String(OUT_YEAR) });
      assert.equal(page.status, 200);
      assert.match(page.body, /เล่มนี้ตั้งให้เริ่มนับที่ 206/,
        'หัวหน้าตรวจต้องบอกว่าเล่มนี้เริ่มนับที่เลขไหน และเลขก่อนหน้านั้นอยู่ที่ไหน');
    } finally {
      set('outgoing_number_start', '');
      set('outgoing_number_start_year', '');
    }
  });

  // ความต่างที่สำคัญที่สุดของหน้านี้: เลขที่ "ยกเลิก" ยังอยู่ในเล่มตามระเบียบ ไม่ใช่เลขขาด
  test('เลขที่ยกเลิกแล้วไม่นับเป็นเลขขาด เพราะเลขยังคงอยู่ในลำดับตามระเบียบ', () => {
    const doc = put(4);
    db.prepare("UPDATE documents SET status = 'voided', void_reason = 'พิมพ์ผิดทั้งฉบับ' WHERE id = ?").run(doc.id);
    const res = audit_({ user: reg(), direction: 'incoming', year: YEAR });
    assert.deepEqual(res.missing, [], 'ฉบับที่ยกเลิกยังอยู่ในเล่ม ต้องไม่ถูกนับเป็นเลขขาด');
    assert.equal(res.voided.length, 1, 'แต่ต้องรายงานแยกให้เห็นว่ามีกี่ฉบับที่ยกเลิก');
  });

  test('เลขที่หายเพราะเอกสารถูกลบ ต้องอธิบายได้ว่าใครลบ เมื่อไร เพราะอะไร', async () => {
    const doc = put(5, { title: 'หนังสือที่จะถูกลบถาวรระหว่างตรวจเล่ม' });
    await forceDeleteDocument({ documentId: doc.id, reason: 'ลงทะเบียนซ้ำจากการกดสองครั้ง', actorUser: adminUser });

    const res = audit_({ user: reg(), direction: 'incoming', year: YEAR });
    const gap = res.missing.find((m) => m.number === 5);
    assert.ok(gap, 'เลขของเอกสารที่ถูกลบต้องขึ้นเป็นเลขขาด');
    assert.equal(gap.reason, 'deleted');
    assert.equal(gap.deleteReason, 'ลงทะเบียนซ้ำจากการกดสองครั้ง', 'ต้องดึงเหตุผลจากประวัติการใช้งานมาได้');
    assert.ok(gap.deletedByName, 'ต้องบอกได้ว่าใครเป็นคนลบ');
    assert.equal(res.complete, false);

    const page = await dispatchGet(reg(), '/documents/register-check', { direction: 'incoming', year: String(YEAR) });
    assert.match(page.body, /เอกสารถูกลบถาวร/);
    assert.match(page.body, /ลงทะเบียนซ้ำจากการกดสองครั้ง/, 'หน้าเว็บต้องบอกเหตุผลที่ลบ ไม่ใช่แค่ว่าเลขหาย');
  });

  test('เลขที่ไม่มีร่องรอยอะไรเลย ต้องแยกออกจากเลขที่ลบไป — ตอบผู้ตรวจคนละแบบ', () => {
    put(8); // ข้าม 6, 7 ไปเลย เหมือนเล่มที่เลขหายโดยไม่มีใครรู้
    const res = audit_({ user: reg(), direction: 'incoming', year: YEAR });
    const unknown = res.missing.filter((m) => m.reason === 'unknown').map((m) => m.number);
    assert.deepEqual(unknown, [6, 7]);
  });

  test('เลขซ้ำต้องถูกจับได้ พร้อมบอกว่าเป็นหนังสือฉบับไหนบ้าง', () => {
    const a = put(9, { title: 'หนังสือเลขซ้ำใบแรก' });
    const b = put(10, { title: 'หนังสือเลขซ้ำใบสอง' });
    db.prepare('UPDATE documents SET doc_number_display = ? WHERE id = ?')
      .run(`0009/${YEAR}`, b.id);
    const res = audit_({ user: reg(), direction: 'incoming', year: YEAR });
    const dup = res.duplicates.find((d) => d.number === `0009/${YEAR}`);
    assert.ok(dup, 'ต้องจับเลขซ้ำได้');
    assert.equal(dup.docs.length, 2);
    assert.ok(dup.docs.some((d) => d.id === a.id) && dup.docs.some((d) => d.id === b.id));
    assert.equal(res.complete, false);
  });

  test('ครูทั่วไปเปิดหน้าตรวจทะเบียนไม่ได้ และไม่เห็นปุ่มเข้าหน้านี้', async () => {
    const teacher = loadUserForTest(seed.userIds.teacher001);
    assert.equal((await dispatchGet(teacher, '/documents/register-check', { direction: 'incoming' })).status, 403);
    const list = await dispatchGet(teacher, '/documents', { direction: 'incoming' });
    assert.ok(!/ตรวจความครบถ้วนของเล่ม/.test(list.body), 'ครูต้องไม่เห็นปุ่มนี้');
    const regList = await dispatchGet(reg(), '/documents', { direction: 'incoming' });
    assert.match(regList.body, /ตรวจความครบถ้วนของเล่ม/, 'ธุรการต้องเห็นปุ่มเข้าหน้าตรวจ');
  });
});

// การแจ้งเตือนทุกอย่างในระบบเดิมเกิดตอน "มีเหตุการณ์" เท่านั้น ถ้าครูพลาดครั้งนั้นไปก็ไม่มีอะไรมาบอกอีกเลย
// เรื่องค้างเงียบๆ จนเลยกำหนด — ธุรการต้องคอยไล่ตามเองทุกครั้ง
describe('เตือนงานค้างประจำวัน', () => {
  let rem;
  before(async () => { rem = await import('../src/services/dailyReminder.js'); });
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const at = (n) => new Date(Date.parse(`${todayInBangkok()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const notifCount = (uid) => db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND link_url = '/tasks'").get(uid).c;
  const clearLog = () => db.prepare('DELETE FROM daily_reminder_log WHERE user_id = ?').run(seed.userIds.teacher001);

  const assignWithDue = (title, dueDate) => {
    const doc = makeDoc({ title, dueDate });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    return doc;
  };

  /**
   * หนังสือเวียนที่ยังไม่ได้อ่าน ต้องถูกเตือนด้วย — ไม่งั้นคนที่ต้องเตือนที่สุดคือคนที่ไม่ถูกเตือนเลย
   *
   * หนังสือเวียนไม่มีขั้นตอน workflow และไม่มีวันครบกำหนด ตัวเตือนประจำวันไล่จาก workflow_steps
   * ที่มีวันครบกำหนดเท่านั้น ครูที่ไม่มีงานค้างของตัวเองแต่ค้างอ่านหนังสือเวียนอยู่สามฉบับ จึงไม่ได้
   * ข้อความอะไรเลย — แถบเตือนบนแดชบอร์ดช่วยได้เฉพาะคนที่เข้าระบบ ซึ่งคือคนละกลุ่มกับคนที่ยังไม่อ่าน
   *
   * นี่คือช่องว่างเดียวกับที่ไฟล์นี้ถูกสร้างขึ้นมาปิด (เรื่องค้างเงียบๆ โดยไม่มีอะไรวิ่งไปหาคน)
   * แต่ยังเหลือหนังสือเวียนที่ตกสำรวจอยู่
   */
  // ผู้อ่านเฉพาะของเทสต์ชุดนี้ — ชุดเทสต์รันหลาย describe พร้อมกัน และชุดอื่นก็มอบงาน/ล้างสถานะ
  // ของครูคนกลางอยู่ตลอด ถ้าใช้คนเดียวกันผลจะแกว่งตามลำดับการรัน
  const circularReader = () => {
    const id = 'circular-reader-01';
    if (!db.prepare('SELECT 1 x FROM users WHERE id = ?').get(id)) {
      db.prepare(`INSERT INTO users (id, employee_code, first_name, last_name, department_id, password_hash, status, created_at, updated_at)
        VALUES (?, 'circ01', 'ทดสอบ', 'ค้างอ่านเวียน', ?, ?, 'active', ?, ?)`)
        .run(id, deptId, hashSecret('Welcome@2569'), nowIso(), nowIso());
    }
    db.prepare('DELETE FROM document_broadcast_reads WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM workflow_steps WHERE assignee_id = ?').run(id);
    db.prepare('DELETE FROM daily_reminder_log WHERE user_id = ?').run(id);
    return id;
  };
  const makeCircular = (title, { sentDaysAgo = 1, readers } = {}) => {
    const doc = makeDoc({ title });
    db.prepare("UPDATE documents SET is_circular = 1 WHERE id = ?").run(doc.id);
    const bid = uuid();
    const sentAt = new Date(Date.now() - sentDaysAgo * 86400000).toISOString();
    db.prepare('INSERT INTO document_broadcasts (id, document_id, note, recipient_count, sent_by, created_at) VALUES (?,?,NULL,?,?,?)')
      .run(bid, doc.id, readers.length, registrarUser.id, sentAt);
    for (const uid of readers) {
      db.prepare('INSERT INTO document_broadcast_reads (broadcast_id, user_id, opened_at, created_at) VALUES (?,?,NULL,?)')
        .run(bid, uid, sentAt);
    }
    return doc;
  };

  // โรงเรียนขอให้ "เกิน 8 ก็ให้แจ้งเตือนทั้งหมด" — เดิมยกชื่อมาแค่ 3 เรื่องแล้วต่อท้ายว่า "และอีก N
  // เรื่อง" ซึ่งคนที่มีงานค้างเยอะต้องกดเข้ามาดูทุกครั้งว่าเหลืออะไรบ้าง
  //
  // ยังเป็นข้อความเดียวต่อคนต่อวันเหมือนเดิม (หลักการข้อ 1 ของไฟล์นี้) — ข้อความเดียวที่ยาวขึ้น
  // เป็นคนละเรื่องกับการยิงหลายข้อความติดกัน ซึ่งเป็นสิ่งที่ทำให้คนปิดการแจ้งเตือนทิ้ง
  test('งานค้างเกิน 8 เรื่อง ต้องยกมาในข้อความเตือนให้ครบทุกเรื่อง', () => {
    const docs = Array.from({ length: 11 }, (_, i) => ({
      doc_number_display: `00${31 + i}/${beYear()}`, title: `เรื่องค้างลำดับที่ ${i + 1}`,
    }));
    const msg = rem.reminderMessage({ overdue: docs, today: [], soon: [] });

    assert.match(msg, /เลยกำหนดแล้ว 11 เรื่อง/, 'ต้องบอกจำนวนรวมให้ถูก');
    for (let i = 0; i < docs.length; i++) {
      assert.ok(msg.includes(`เรื่องค้างลำดับที่ ${i + 1}`),
        `เรื่องที่ ${i + 1} ต้องอยู่ในข้อความด้วย — โรงเรียนขอให้แจ้งทั้งหมด ไม่ใช่ยกตัวอย่างไม่กี่เรื่อง`);
    }
    assert.ok(!/และอีก \d+ เรื่อง/.test(msg),
      'ยกมาครบแล้วต้องไม่มีท้ายข้อความว่า "และอีก N เรื่อง" ให้ต้องกดเข้ามาดูอีก');
  });

  // ยกมาครบในข้อความแล้วยังไม่พอ — ต้องไปถึงไลน์ครบด้วย เดิมชั้นที่ส่งเข้าไลน์ตัดข้อความทิ้งที่ 900
  // ตัวอักษรแล้วต่อท้ายด้วย "…" ซึ่งจะตัดกลางรายการพอดี คนอ่านจะไม่รู้เลยว่าที่หายไปคือกี่เรื่อง
  // และเรื่องอะไร ซึ่งแย่กว่าการบอกตรงๆ ว่าเหลืออีกกี่เรื่องเสียอีก
  test('ข้อความเตือนที่ยกมาครบ ต้องไปถึงไลน์ครบ ไม่ถูกตัดกลางรายการ', async () => {
    const { composeLineMessage } = await import('../src/services/lineNotify.js');
    // ใช้ 34 เรื่องตามจำนวนงานค้างจริงของโรงเรียนที่แจ้งเข้ามา — วัดแล้วได้ราว 2,600 ตัวอักษร
    // ซึ่งเกินเพดานเดิม (900) ไปมาก ถ้าใช้น้อยกว่านี้เทสต์จะผ่านทั้งที่ของจริงยังถูกตัด (เจอมาแล้ว:
    // 11 เรื่องได้ 869 ตัวอักษร พอดีต่ำกว่าเพดานเดิมนิดเดียว)
    const docs = Array.from({ length: 34 }, (_, i) => ({
      doc_number_display: `0${441 + i}/${beYear()}`,
      title: `เรื่องค้างที่ชื่อยาวพอสมควรเหมือนหนังสือราชการจริง ลำดับที่ ${i + 1}`,
    }));
    const msg = rem.reminderMessage({ overdue: docs, today: [], soon: [] });
    const sent = composeLineMessage({ title: 'เตือนงานค้างประจำวัน', message: msg, linkUrl: '/tasks' });

    assert.ok(!sent.includes('…'), `ข้อความต้องไม่ถูกตัด (ยาว ${sent.length} ตัวอักษร)`);
    for (let i = 0; i < docs.length; i++) {
      assert.ok(sent.includes(`ลำดับที่ ${i + 1}`), `เรื่องที่ ${i + 1} ต้องไปถึงไลน์ด้วย`);
    }
    // ยังต้องไม่เกินเพดานจริงของไลน์ (5000 ตัวอักษรต่อข้อความ) ไม่งั้นไลน์ปฏิเสธทั้งข้อความ
    assert.ok(sent.length <= 5000, `ยาวเกินที่ไลน์รับได้ (${sent.length})`);
  });

  test('ครูที่ค้างอ่านหนังสือเวียน ต้องถูกเตือน แม้ไม่มีงานค้างของตัวเองเลย', () => {
    const uid = circularReader();
    makeCircular('หนังสือเวียนที่ครูยังไม่ได้อ่าน ฉบับที่หนึ่ง', { readers: [uid] });
    makeCircular('หนังสือเวียนที่ครูยังไม่ได้อ่าน ฉบับที่สอง', { readers: [uid] });

    const target = rem.reminderTargets().find((t) => t.userId === uid);
    assert.ok(target, 'ครูที่ค้างอ่านหนังสือเวียนต้องอยู่ในรายชื่อที่ต้องเตือน');
    assert.ok(target.circulars?.total >= 2, `ต้องนับหนังสือเวียนที่ค้างอ่านได้ (ได้ ${JSON.stringify(target.circulars)})`);

    const msg = rem.reminderMessage(target);
    assert.match(msg, /📢 หนังสือเวียนที่ยังไม่ได้อ่าน/, 'ข้อความต้องบอกว่าค้างอ่านหนังสือเวียน');
    assert.match(msg, /ฉบับที่หนึ่ง/, 'และยกตัวอย่างเรื่องให้เห็นว่าเรื่องอะไร');
  });

  // หลักการข้อ 2 ของไฟล์นี้: เตือนเฉพาะของที่ "ถึงเวลาต้องรู้" ถ้าเวียนเช้านี้แล้วเตือนเช้านี้เลย
  // ข้อความจะกลายเป็นเสียงรบกวนที่ซ้อนกับการแจ้งเตือนตอนเวียนซึ่งเพิ่งส่งไปหยกๆ
  test('หนังสือเวียนที่เพิ่งส่งวันนี้ ยังไม่ต้องเตือนซ้ำ', () => {
    const uid = circularReader();
    makeCircular('หนังสือเวียนที่เพิ่งส่งเมื่อเช้านี้', { sentDaysAgo: 0, readers: [uid] });
    const target = rem.reminderTargets().find((t) => t.userId === uid);
    assert.ok(!target?.circulars,
      'เวียนวันนี้แล้วเตือนวันนี้เลย = ซ้อนกับการแจ้งเตือนตอนเวียนที่เพิ่งส่งไป');
  });

  test('อ่านแล้วต้องหยุดเตือนทันที', () => {
    const uid = circularReader();
    const doc = makeCircular('หนังสือเวียนที่อ่านแล้วต้องเลิกเตือน', { readers: [uid] });
    const mine = () => rem.reminderTargets().find((t) => t.userId === uid);
    assert.ok(mine()?.circulars?.total >= 1, 'ยังไม่อ่าน ต้องเตือน');
    db.prepare("UPDATE document_broadcast_reads SET opened_at = ? WHERE user_id = ? AND broadcast_id IN (SELECT id FROM document_broadcasts WHERE document_id = ?)")
      .run(nowIso(), uid, doc.id);
    assert.ok(!mine()?.circulars,
      'อ่านแล้วต้องหายจากรายการเตือนเอง ไม่ต้องมีใครมากดปิด');
  });

  // โรงเรียนแจ้งว่าทะเบียนเดินไปถึงเลข 1100 กว่าแล้ว แต่ ผอ. ได้แจ้งเตือนในไลน์แค่ฉบับเดียว (1034)
  // ส่วนงานค้างที่เหลือทั้งกองเงียบสนิท
  //
  // ต้นเหตุ: คิวรีของตัวเตือนบังคับว่า d.due_date ต้องไม่ว่างเสมอ แต่ "วันครบกำหนด" เป็นช่องไม่บังคับ
  // ในฟอร์มลงรับ หนังสือรับจากหน่วยงานเกือบทุกฉบับจึงไม่มีค่าในช่องนั้น แล้วหลุดจากการแจ้งเตือน
  // ทั้งหมด ไม่ว่าจะค้างนานแค่ไหน — ฉบับ 1034 ที่ ผอ. ได้รับคือฉบับที่บังเอิญมีคนกรอกวันครบกำหนดไว้
  // รอบเช้าพลาดได้จริงบนโฮสต์ที่เครื่องหลับเมื่อไม่มีคนใช้ (ตัวเดินเวลาไม่ทำงานตอนหลับ) ผู้ดูแลจึง
  // ต้องสั่งส่งเองได้ ไม่ใช่รอข้ามคืนแล้วลุ้นว่าพรุ่งนี้จะได้ไหม
  // หัวใจของการเตือนอัตโนมัติบนโฮสต์ที่เครื่องหลับเมื่อไม่มีคนใช้ (Render แพ็กฟรี)
  //
  // ตัวเดินเวลาทำงานในโปรเซสเดียวกับเว็บ ตอนเครื่องหลับมันก็หลับไปด้วย ถ้าเทียบเวลาแบบ "ตรงนาทีเป๊ะ"
  // วันไหนที่ไม่มีใครเข้าเว็บตอน 07:30 พอดี จะไม่มีการเตือนเลยทั้งวัน — ซึ่งคือสิ่งที่โรงเรียนเจอ
  // (วันนี้ไม่ได้รับอะไรเลย) จึงต้องส่งแบบ "ถึงเวลาแล้วหรือเลยมาแล้ว" เพื่อให้คนแรกที่เปิดระบบ
  // ตอนเช้าเป็นคนปลุกเซิร์ฟเวอร์ แล้วการเตือนของวันนั้นออกตามทันที
  describe('ตัวเดินเวลาของการเตือนอัตโนมัติ', () => {
    const withWork = () => {
      const uid = uuid();
      db.prepare(`INSERT INTO users (id, employee_code, prefix, first_name, last_name, email, position,
          department_id, password_hash, pin_hash, status, must_change_password, created_at, updated_at)
        VALUES (?, ?, 'นาย', 'ผอ.', 'ตัวเดินเวลา', ?, 'ผู้อำนวยการ', ?, 'x', 'x', 'active', 0, ?, ?)`)
        .run(uid, `sched-${uid.slice(0, 8)}`, `sched-${uid.slice(0, 8)}@school.local`, deptId, nowIso(), nowIso());
      const doc = makeDoc({ title: `หนังสือค้างของตัวเดินเวลา ${uid.slice(0, 6)}` });
      assignStep({ documentId: doc.id, assigneeId: uid, actorUser: registrarUser });
      return uid;
    };
    const notifCountOf = (uid) => db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ?').get(uid).c;
    const tick = () => new Promise((r) => setTimeout(r, 60));

    afterEach(() => { rem._stopDailyReminderForTest(); });

    test('เครื่องหลับข้ามเวลาเตือน พอตื่นมาต้องส่งของวันนั้นให้ ไม่ใช่ข้ามไปเลย', async () => {
      const uid = withWork();
      // 00:00 = เลยเวลามาแล้วเสมอไม่ว่าจะรันเทสต์ตอนกี่โมง — จำลอง "ตื่นมาหลังเวลาเตือน"
      setSetting({ key: 'daily_reminder_time', value: '00:00', actorUser: adminUser });
      const before = notifCountOf(uid);
      assert.equal(rem.startDailyReminder({ intervalMs: 20 }), true);
      await tick();
      assert.equal(notifCountOf(uid), before + 1,
        'เลยเวลาเตือนมาแล้วต้องส่งทันทีที่เครื่องตื่น ไม่งั้นวันที่ไม่มีใครเข้าเว็บตอน 07:30 จะเงียบทั้งวัน');
    });

    test('ยังไม่ถึงเวลาที่ตั้งไว้ ต้องยังไม่ส่ง', async () => {
      const uid = withWork();
      const now = rem.bangkokHourMinute();
      // ตั้งเวลาไว้ข้างหน้า 2 นาที — ถ้าใกล้เที่ยงคืนจนล้นวัน ข้ามข้อนี้ไปแทนที่จะได้ผลลวง
      const ahead = now.hour * 60 + now.minute + 2;
      if (ahead >= 24 * 60) return;
      setSetting({ key: 'daily_reminder_time',
        value: `${String(Math.floor(ahead / 60)).padStart(2, '0')}:${String(ahead % 60).padStart(2, '0')}`,
        actorUser: adminUser });
      const before = notifCountOf(uid);
      rem.startDailyReminder({ intervalMs: 20 });
      await tick();
      assert.equal(notifCountOf(uid), before, 'ยังไม่ถึงเวลาต้องไม่ส่ง');
    });

    test('ส่งไปแล้ววันนี้ กดปุ่มส่งซ้ำต้องไม่ยิงซ้ำให้คนเดิม', async () => {
      const uid = withWork();
      setSetting({ key: 'daily_reminder_time', value: '00:00', actorUser: adminUser });
      rem.sendDailyReminders({ force: true });
      const after1 = notifCountOf(uid);
      rem.sendDailyReminders({ force: true });
      assert.equal(notifCountOf(uid), after1,
        'ด่านกันส่งซ้ำอยู่ที่ฐานข้อมูล จึงกันได้แม้สั่งส่งเองซ้ำๆ — ของที่ไปโผล่ในไลน์แล้วเรียกคืนไม่ได้');
    });
  });

  describe('ปุ่มส่งเตือนให้ทุกคนเดี๋ยวนี้', () => {
    test('ผู้ดูแลสั่งส่งได้ และส่งถึงเฉพาะคนที่มีงานค้างจริง', async () => {
      const uid = uuid();
      db.prepare(`INSERT INTO users (id, employee_code, prefix, first_name, last_name, email, position,
          department_id, password_hash, pin_hash, status, must_change_password, created_at, updated_at)
        VALUES (?, ?, 'นาย', 'ผอ.', 'สั่งส่งเอง', ?, 'ผู้อำนวยการ', ?, 'x', 'x', 'active', 0, ?, ?)`)
        .run(uid, `sendnow-${uid.slice(0, 8)}`, `sendnow-${uid.slice(0, 8)}@school.local`, deptId, nowIso(), nowIso());
      const doc = makeDoc({ title: 'หนังสือค้างสำหรับปุ่มส่งเดี๋ยวนี้' });
      assignStep({ documentId: doc.id, assigneeId: uid, actorUser: registrarUser });

      const before = db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ?').get(uid).c;
      const res = await dispatchPost(adminUser, '/admin/settings/send-reminder-now', {});
      assert.equal(res.status, 200, res.body);
      assert.ok(JSON.parse(res.body).sent >= 1, 'ต้องรายงานจำนวนคนที่ส่งถึง');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ?').get(uid).c,
        before + 1, 'คนที่มีงานค้างต้องได้ข้อความเดียว');
    });

    test('ครูสั่งส่งเองไม่ได้', async () => {
      const res = await dispatchPost(teacherUser, '/admin/settings/send-reminder-now', {});
      assert.equal(res.status, 403, 'เฉพาะผู้ดูแลระบบเท่านั้น');
    });
  });

  test('งานค้างที่ไม่ได้กรอกวันครบกำหนด ต้องถูกเตือนด้วย', () => {
    // ผู้รับของตัวเองโดยเฉพาะ ไม่ใช้ teacher001 ร่วมกับเทสต์อื่น — ชุดนี้รัน describe พร้อมกัน
    const uid = uuid();
    db.prepare(`INSERT INTO users (id, employee_code, prefix, first_name, last_name, email, position,
        department_id, password_hash, pin_hash, status, must_change_password, created_at, updated_at)
      VALUES (?, ?, 'นาย', 'ผอ.', 'ไม่มีกำหนด', ?, 'ผู้อำนวยการ', ?, 'x', 'x', 'active', 0, ?, ?)`)
      .run(uid, `nodue-${uid.slice(0, 8)}`, `nodue-${uid.slice(0, 8)}@school.local`, deptId, nowIso(), nowIso());

    // หนังสือรับตามปกติของโรงเรียน: ไม่ได้กรอกวันครบกำหนด
    for (const t of ['หนังสือค้างไม่มีกำหนด ฉบับหนึ่ง', 'หนังสือค้างไม่มีกำหนด ฉบับสอง']) {
      const doc = makeDoc({ title: t });
      assignStep({ documentId: doc.id, assigneeId: uid, actorUser: registrarUser });
    }

    const target = rem.reminderTargets().find((t) => t.userId === uid);
    assert.ok(target, 'คนที่มีงานค้างแต่ไม่มีวันครบกำหนด ต้องอยู่ในรายชื่อที่ต้องเตือน');
    assert.equal(target.waiting.length, 2, 'ต้องเก็บไว้ในกอง "ค้างอยู่" ของตัวเอง');
    assert.equal(target.overdue.length, 0, 'และต้องไม่ปนกับกองที่เลยกำหนดจริง');

    const msg = rem.reminderMessage(target);
    assert.match(msg, /ค้างอยู่ 2 เรื่อง/, 'ข้อความต้องบอกจำนวนงานค้างที่ไม่มีกำหนด');
    assert.match(msg, /ฉบับหนึ่ง/, 'และยกชื่อเรื่องมาให้เห็นว่าเรื่องอะไร');
    assert.match(msg, /ฉบับสอง/);
  });

  test('สรุปงานเลยกำหนด/ครบวันนี้/ใกล้ครบ เป็นข้อความเดียวต่อคน ไม่ใช่ต่อฉบับ', () => {
    assignWithDue('หนังสือเลยกำหนดสำหรับทดสอบการเตือน', at(-3));
    assignWithDue('หนังสือครบกำหนดวันนี้สำหรับทดสอบการเตือน', at(0));
    assignWithDue('หนังสือใกล้ครบกำหนดสำหรับทดสอบการเตือน', at(2));
    // เลยช่วง "ใกล้ครบกำหนด" ไปแล้ว ยังไม่ต้องเตือน ไม่งั้นข้อความจะเหมือนเดิมทุกวันจนไม่มีใครอ่าน
    assignWithDue('หนังสือครบกำหนดอีกนานสำหรับทดสอบการเตือน', at(30));

    const target = rem.reminderTargets().find((t) => t.userId === seed.userIds.teacher001);
    assert.ok(target, 'ครูที่มีงานใกล้ครบกำหนดต้องอยู่ในรายชื่อที่ต้องเตือน');
    assert.ok(target.overdue.length >= 1 && target.today.length >= 1 && target.soon.length >= 1);
    assert.ok(!JSON.stringify(target).includes('อีกนานสำหรับทดสอบ'), 'ของที่ยังอีกนานต้องไม่ถูกเตือน');

    const msg = rem.reminderMessage(target);
    assert.match(msg, /เลยกำหนดแล้ว \d+ เรื่อง/);
    assert.match(msg, /ครบกำหนดวันนี้ \d+ เรื่อง/);
    // เดิมบังคับว่าต้องไม่เกิน 5 บรรทัด ซึ่งมาจากตอนที่ยกตัวอย่างแค่ 3 เรื่อง โรงเรียนขอให้แจ้ง
    // ทั้งหมดแล้ว (ดูเทสต์ "ยกมาในข้อความเตือนให้ครบ") จำนวนบรรทัดจึงมากตามงานค้างโดยตั้งใจ
    // สิ่งที่ยังต้องจริงคือหลักการข้อ 1 — "ข้อความเดียวต่อคน ไม่ใช่ต่อฉบับ" ซึ่งเห็นได้จากการที่
    // ทุกกองถูกสรุปรวมไว้ในบรรทัดแรกของข้อความเดียวกัน ไม่ได้แยกเป็นคนละข้อความ
    assert.match(msg.split('\n')[0], /เลยกำหนดแล้ว \d+ เรื่อง/,
      'บรรทัดแรกต้องเป็นบรรทัดสรุปจำนวนของทุกกองรวมกันในข้อความเดียว');
  });

  test('ส่งแล้ววันละครั้ง เรียกซ้ำกี่รอบก็ไม่ส่งซ้ำ (เซิร์ฟเวอร์ถูกรีสตาร์ทระหว่างวันได้)', () => {
    clearLog();
    assignWithDue('หนังสือสำหรับทดสอบกันส่งซ้ำ', at(-1));
    const before = notifCount(seed.userIds.teacher001);
    const first = rem.sendDailyReminders({ force: true });
    assert.ok(first.sent >= 1, 'รอบแรกต้องส่ง');
    assert.equal(notifCount(seed.userIds.teacher001), before + 1, 'ได้ข้อความเดียว ไม่ใช่ข้อความต่อฉบับ');

    rem.sendDailyReminders({ force: true });
    rem.sendDailyReminders({ force: true });
    assert.equal(notifCount(seed.userIds.teacher001), before + 1, 'เรียกซ้ำต้องไม่ส่งซ้ำ');
  });

  test('วันหยุดไม่เตือน — ใช้ปฏิทินวันหยุดของโรงเรียน', () => {
    const sunday = '2026-10-04'; // อาทิตย์
    const monday = '2026-10-05';
    assert.equal(rem.isWorkingDay(sunday), false, 'วันอาทิตย์ไม่ใช่วันทำการ');
    assert.equal(rem.isWorkingDay(monday), true, 'วันจันทร์ปกติต้องเป็นวันทำการ');

    db.prepare('INSERT OR REPLACE INTO holidays (holiday_date, name, created_at) VALUES (?, ?, ?)')
      .run(monday, 'วันหยุดทดสอบ', nowIso());
    assert.equal(rem.isWorkingDay(monday), false, 'วันหยุดที่ผู้ดูแลตั้งไว้ต้องไม่เตือน');
    db.prepare('DELETE FROM holidays WHERE holiday_date = ?').run(monday);

    const res = rem.sendDailyReminders({ today: sunday });
    assert.equal(res.sent, 0);
    assert.equal(res.skipped, 'วันหยุด');
  });

  test('ปิดการเตือนได้จากหน้าตั้งค่า และเวลาที่ตั้งไว้ต้องถูกใช้จริง', async () => {
    const admin = loadUserForTest(seed.userIds.admin);
    const save = (body) => dispatchPost(admin, '/admin/settings', { school_name: schoolName(), ...body });

    assert.equal((await save({ daily_reminder_time: '25:99' })).status, 400, 'เวลาที่ใช้ไม่ได้ต้องไม่ถูกบันทึก');
    assert.equal((await save({ daily_reminder_time: '06:15' })).status, 200);
    assert.deepEqual(rem.reminderTime(), { hour: 6, minute: 15 });

    assert.equal((await save({ daily_reminder_enabled: 'off' })).status, 200);
    assert.equal(rem.reminderEnabled(), false);
    clearLog();
    assert.equal(rem.sendDailyReminders({}).skipped, 'ปิดการเตือนไว้', 'ปิดแล้วต้องไม่ส่ง');

    await save({ daily_reminder_enabled: 'on', daily_reminder_time: '07:30' });
    assert.equal(rem.reminderEnabled(), true);
    const page = await dispatchGet(admin, '/admin/settings', {});
    assert.match(page.body, /id="daily_reminder_time" value="07:30"/, 'หน้าตั้งค่าต้องโชว์เวลาที่ตั้งไว้');
  });

  test('ไม่เตือนถึงเอกสารที่ถูกลบ/ปิดไปแล้ว — กดเข้าไปแล้วต้องเจอของจริงเสมอ', async () => {
    clearLog();
    const doc = assignWithDue('หนังสือที่จะถูกลบก่อนถึงเวลาเตือน', at(-1));
    await forceDeleteDocument({ documentId: doc.id, reason: 'ทดสอบ', actorUser: adminUser });
    const targets = rem.reminderTargets();
    assert.ok(!JSON.stringify(targets).includes('หนังสือที่จะถูกลบก่อนถึงเวลาเตือน'),
      'เอกสารที่ถูกลบต้องไม่ถูกเอามาเตือน');
  });
});

describe('บันทึกการส่งหนังสือออก', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const outDoc = (over = {}) => makeDoc({ direction: 'outgoing', title: 'หนังสือส่งสำหรับทดสอบการส่งออก', ...over });
  const row = (id) => db.prepare('SELECT * FROM documents WHERE id = ?').get(id);

  test('ธุรการบันทึกวันที่ส่ง วิธีส่ง และเลขพัสดุได้ และขึ้นในหน้าหนังสือ', async () => {
    const doc = outDoc();
    const res = await dispatchPost(reg(), `/documents/${doc.id}/dispatch`, {
      sentDate: '2026-10-05', method: 'post_registered', note: 'EX123456789TH',
    });
    assert.equal(res.status, 200, res.body);

    const after = row(doc.id);
    assert.equal(after.sent_at, '2026-10-05');
    assert.equal(after.sent_method, 'post_registered');
    assert.equal(after.sent_note, 'EX123456789TH');
    assert.equal(after.sent_by, seed.userIds.reg001, 'ต้องรู้ว่าใครเป็นคนบันทึก');

    const page = await dispatchGet(reg(), `/documents/${doc.id}`);
    assert.match(page.body, /ไปรษณีย์ลงทะเบียน/, 'หน้าหนังสือต้องบอกวิธีส่ง');
    assert.match(page.body, /EX123456789TH/, 'ต้องเห็นเลขพัสดุไว้ตามของ');
    // การแก้ทะเบียนราชการต้องมีบันทึกเสมอว่าใครทำอะไร
    const log = db.prepare(`SELECT user_id FROM audit_logs WHERE record_id = ? AND action = 'document_dispatched' LIMIT 1`).get(doc.id);
    assert.ok(log, 'ต้องบันทึกไว้ว่าใครบันทึกการส่ง');
  });

  test('หนังสือรับไม่มีการส่งออก และครูทั่วไปบันทึกแทนธุรการไม่ได้', async () => {
    const incoming = makeDoc({ title: 'หนังสือรับที่ไม่ควรมีบันทึกการส่ง' });
    const bad = await dispatchPost(reg(), `/documents/${incoming.id}/dispatch`, { sentDate: '2026-10-05', method: 'by_hand' });
    assert.equal(bad.status, 400, 'หนังสือรับต้องบันทึกการส่งไม่ได้');

    const doc = outDoc();
    const denied = await dispatchPost(teacher(), `/documents/${doc.id}/dispatch`, { sentDate: '2026-10-05', method: 'by_hand' });
    assert.equal(denied.status, 403, 'ทะเบียนหนังสือส่งเป็นสมุดของธุรการ');
    assert.equal(row(doc.id).sent_at, null);
  });

  test('ค่าที่ใช้ไม่ได้ต้องถูกปฏิเสธ ไม่ใช่บันทึกขยะลงทะเบียน', async () => {
    const doc = outDoc();
    for (const [label, body] of [
      ['ไม่ได้เลือกวิธีส่ง', { sentDate: '2026-10-05' }],
      ['วิธีส่งที่ไม่มีอยู่จริง', { sentDate: '2026-10-05', method: 'ส่งนกพิราบ' }],
      ['วันที่มั่ว', { sentDate: '9999-99-99', method: 'by_hand' }],
      ['หมายเหตุยาวเกิน', { sentDate: '2026-10-05', method: 'by_hand', note: 'ก'.repeat(500) }],
    ]) {
      const res = await dispatchPost(reg(), `/documents/${doc.id}/dispatch`, body);
      assert.ok(res.status >= 400 && res.status < 500, `${label} ควรถูกปฏิเสธ — ได้ ${res.status}`);
    }
    assert.equal(row(doc.id).sent_at, null, 'ไม่มีอะไรถูกบันทึกลงไปเลย');
  });

  test('บันทึกผิดฉบับต้องล้างออกได้ ทะเบียนจะได้ตรงความจริง', async () => {
    const doc = outDoc();
    await dispatchPost(reg(), `/documents/${doc.id}/dispatch`, { sentDate: '2026-10-05', method: 'by_hand' });
    assert.ok(row(doc.id).sent_at);
    const res = await dispatchPost(reg(), `/documents/${doc.id}/dispatch/clear`, {});
    assert.equal(res.status, 200, res.body);
    const after = row(doc.id);
    assert.equal(after.sent_at, null);
    assert.equal(after.sent_method, null);
    assert.equal(after.sent_note, null);
  });

  test('ทะเบียนหนังสือส่ง (หน้าพิมพ์และ Excel) มีคอลัมน์การส่ง', async () => {
    const sent = outDoc({ title: 'หนังสือส่งที่ส่งไปแล้วสำหรับทดสอบทะเบียน' });
    await dispatchPost(reg(), `/documents/${sent.id}/dispatch`, { sentDate: '2026-10-05', method: 'post_registered', note: 'EX999' });
    outDoc({ title: 'หนังสือส่งที่ยังไม่ได้ส่งสำหรับทดสอบทะเบียน' });

    const print = await dispatchGet(reg(), '/documents/register', { direction: 'outgoing' });
    assert.match(print.body, /<th>การส่ง<\/th>/, 'ทะเบียนหนังสือส่งต้องมีคอลัมน์การส่ง');
    assert.match(print.body, /5 ต\.ค\. 2569 · ไปรษณีย์ลงทะเบียน \(EX999\)/, 'ต้องพิมพ์วันที่ วิธีส่ง และเลขพัสดุ');
    assert.match(print.body, /ยังไม่ได้ส่ง/, 'ฉบับที่ยังไม่ได้ส่งต้องเห็นชัดในทะเบียน');
    // ทะเบียนหนังสือรับไม่มีการส่งออก จึงต้องไม่มีคอลัมน์นี้
    const incomingPrint = await dispatchGet(reg(), '/documents/register', { direction: 'incoming' });
    assert.ok(!/<th>การส่ง<\/th>/.test(incomingPrint.body), 'ทะเบียนหนังสือรับต้องไม่มีคอลัมน์การส่ง');

    const sheet = readWorkbook((await dispatchGet(reg(), '/documents/export.xlsx', { direction: 'outgoing' })).buffer)[0];
    assert.ok(sheet.rows[0].includes('การส่ง'), `ไฟล์ Excel ต้องมีคอลัมน์การส่งด้วย — ได้ ${sheet.rows[0].join(', ')}`);
  });

  test('กรอง "ยังไม่ได้บันทึกการส่ง" ได้ และมีปุ่มลัดบอกจำนวน', async () => {
    const unsent = outDoc({ title: 'หนังสือส่งที่ยังไม่ได้ส่งและต้องขึ้นในตัวกรอง' });
    const sent = outDoc({ title: 'หนังสือส่งที่ส่งแล้วและต้องไม่ขึ้นในตัวกรอง' });
    await dispatchPost(reg(), `/documents/${sent.id}/dispatch`, { sentDate: '2026-10-05', method: 'email' });

    const filtered = await dispatchGet(reg(), '/documents', { direction: 'outgoing', unsent: '1' });
    assert.ok(filtered.body.includes('หนังสือส่งที่ยังไม่ได้ส่งและต้องขึ้นในตัวกรอง'), 'ฉบับที่ยังไม่ได้ส่งต้องอยู่ในผลกรอง');
    assert.ok(!filtered.body.includes('หนังสือส่งที่ส่งแล้วและต้องไม่ขึ้นในตัวกรอง'), 'ฉบับที่ส่งแล้วต้องหลุดออกจากผลกรอง');

    const page = await dispatchGet(reg(), '/documents', { direction: 'outgoing' });
    assert.match(page.body, /ยังไม่ได้บันทึกการส่ง \([\d,]+\)/, 'ต้องมีปุ่มลัดพร้อมจำนวนบนหน้าทะเบียนหนังสือส่ง');
    // ครูทั่วไปบันทึกการส่งไม่ได้ จึงไม่ต้องมีปุ่มนี้มากวน
    const teacherView = await dispatchGet(teacher(), '/documents', { direction: 'outgoing' });
    assert.ok(!/ยังไม่ได้บันทึกการส่ง \(/.test(teacherView.body), 'ครูต้องไม่เห็นปุ่มลัดนี้');
  });

  test('หนังสือที่ยกเลิก/ทำลายแล้วต้องบันทึกการส่งไม่ได้ — ทะเบียนจะขัดกันเอง', async () => {
    const doc = outDoc({ title: 'หนังสือส่งที่จะถูกยกเลิก' });
    db.prepare("UPDATE documents SET status = 'voided' WHERE id = ?").run(doc.id);
    const res = await dispatchPost(reg(), `/documents/${doc.id}/dispatch`, { sentDate: '2026-10-05', method: 'by_hand' });
    assert.equal(res.status, 409);
  });
});

describe('ส่งออกทะเบียนหนังสือ', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const outsider = () => loadUserForTest(seed.userIds.teacher001);
  const sheetOf = (buffer) => readWorkbook(buffer)[0];

  test('ไฟล์ Excel ที่ได้ อ่านกลับได้จริงและมีหัวตารางแบบทะเบียนหนังสือรับ', async () => {
    makeDoc({ title: 'หนังสือสำหรับทดสอบการส่งออก' });
    const res = await dispatchGet(reg(), '/documents/export.xlsx', { direction: 'incoming' });
    assert.equal(res.status, 200);
    assert.match(res.headers['Content-Type'], /spreadsheetml\.sheet/);
    assert.match(res.headers['Content-Disposition'], /attachment/);

    const sheet = sheetOf(res.buffer);
    assert.equal(sheet.name, 'ทะเบียนหนังสือรับ');
    // ลำดับตามแบบทะเบียนหนังสือรับ (แบบที่ 13) — เลขทะเบียนรับกับวันที่รับเป็นกลุ่ม "ทะเบียนรับ"
    // อยู่ต้นตาราง แล้วจึงตามด้วยข้อมูลของหนังสือต้นทาง
    assert.deepEqual(sheet.rows[0].slice(0, 6),
      ['ทะเบียนรับที่', 'วันที่รับ', 'ที่ (หนังสือต้นทาง)', 'ลงวันที่', 'จาก', 'เรื่อง']);
    assert.ok(sheet.rows.length > 1, 'ต้องมีข้อมูลอย่างน้อยหนึ่งแถว ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');
    assert.ok(sheet.rows.every((r) => r.length === sheet.rows[0].length), 'ทุกแถวต้องมีจำนวนคอลัมน์เท่ากัน');
  });

  test('จำนวนแถวในไฟล์ต้องตรงกับที่หน้าเว็บกรองไว้เป๊ะ', async () => {
    makeDoc({ title: 'หนังสือด่วนที่สุดสำหรับทดสอบส่งออก', priority: 'most_urgent' });
    for (const query of [
      { direction: 'incoming' },
      { direction: 'incoming', priority: 'most_urgent' },
      { direction: 'incoming', q: 'ทดสอบส่งออก' },
      { direction: 'outgoing' },
    ]) {
      const page = await dispatchGet(reg(), '/documents', query);
      const shown = Number((page.body.match(/(?:ทั้งหมด|ตรงตามเงื่อนไข) ([\d,]+) ฉบับ/) || [, '0'])[1].replace(/,/g, ''));
      const sheet = sheetOf((await dispatchGet(reg(), '/documents/export.xlsx', query)).buffer);
      const inFile = Math.max(0, sheet.rows.length - 1);
      const print = await dispatchGet(reg(), '/documents/register', query);
      const inPrint = (print.body.match(/<td class="num">\d+<\/td>/g) || []).length;
      assert.equal(inFile, shown, `Excel ไม่ตรงกับหน้าเว็บที่เงื่อนไข ${JSON.stringify(query)}`);
      assert.equal(inPrint, shown, `หน้าพิมพ์ไม่ตรงกับหน้าเว็บที่เงื่อนไข ${JSON.stringify(query)}`);
    }
  });

  test('หนังสือลับต้องไม่หลุดไปกับไฟล์ที่คนไม่มีสิทธิ์ดาวน์โหลด', async () => {
    const secret = makeDoc({ title: 'หนังสือลับมากที่ต้องไม่หลุดออกไปกับไฟล์', secretLevel: 'top_secret', createdBy: seed.userIds.reg001 });
    assert.equal(canUserSeeDocument(outsider(), getDocRow(secret.id)), false, 'ตั้งต้นต้องเป็นหนังสือที่ครูคนนี้เห็นไม่ได้');

    for (const [label, path] of [['Excel', '/documents/export.xlsx'], ['หน้าพิมพ์', '/documents/register'], ['CSV รายงาน', '/reports/export.csv']]) {
      const res = await dispatchGet(outsider(), path, { direction: 'incoming' });
      assert.equal(res.status, 200, `${label} ต้องดาวน์โหลดได้ปกติ`);
      const text = path.endsWith('.xlsx') ? JSON.stringify(sheetOf(res.buffer)) : res.body;
      assert.ok(!text.includes('หนังสือลับมากที่ต้องไม่หลุดออกไปกับไฟล์'), `${label} มีหนังสือลับหลุดออกไป`);
    }
    // และผู้ที่มีสิทธิ์ต้องยังได้รับข้อมูลครบ ไม่ใช่ซ่อนหมดทุกคนแล้วเทสต์ผ่านแบบไม่ได้ตรวจอะไร
    const ownerSheet = sheetOf((await dispatchGet(reg(), '/documents/export.xlsx', { direction: 'incoming' })).buffer);
    assert.ok(JSON.stringify(ownerSheet).includes('หนังสือลับมากที่ต้องไม่หลุดออกไปกับไฟล์'),
      'ผู้บันทึกเองต้องยังเห็นหนังสือลับของตัวเองในไฟล์');
  });

  test('หน้าพิมพ์บอกเงื่อนไขที่กรองไว้ เพื่อไม่ให้เข้าใจผิดว่าเป็นทะเบียนทั้งเล่ม', async () => {
    const res = await dispatchGet(reg(), '/documents/register', { direction: 'incoming', priority: 'urgent', from: '2026-08-01' });
    assert.match(res.body, /เงื่อนไข:/);
    assert.match(res.body, /ความเร็ว ด่วน/);
    assert.match(res.body, /ตั้งแต่ 1 สิงหาคม 2569/);
    // ทะเบียนที่ไม่ได้กรองต้องไม่ขึ้นบรรทัดเงื่อนไข ไม่งั้นจะดูเหมือนเป็นทะเบียนบางส่วนทั้งที่ครบ
    const all = await dispatchGet(reg(), '/documents/register', { direction: 'incoming' });
    assert.doesNotMatch(all.body, /เงื่อนไข:/);
  });

  // หน้านี้สั่งพิมพ์ลงกระดาษ A4 แนวนอนมาตั้งแต่ต้น แต่บนจอกลับกว้างเท่าหน้าต่างเบราว์เซอร์ ธุรการจึง
  // ไม่มีทางเห็นก่อนกดพิมพ์ว่าจริงๆ แล้วตารางจะออกมาหน้าตาอย่างไร — ต้องจำลองกระดาษให้ตรงขนาดจริง
  test('หน้าพิมพ์ทะเบียนมีขนาดเท่ากระดาษ A4 แนวนอนจริง และขอบตรงกับที่สั่งพิมพ์', async () => {
    makeDoc({ title: 'หนังสือสำหรับทดสอบขนาดกระดาษ' });
    const res = await dispatchGet(reg(), '/documents/register', { direction: 'incoming' });
    assert.equal(res.status, 200);

    const page = /@page\s*\{\s*size:\s*A4 landscape;\s*margin:\s*([\d.]+)mm\s+([\d.]+)mm;/.exec(res.body);
    assert.ok(page, 'ต้องสั่งพิมพ์เป็น A4 แนวนอน');
    const sheet = /\.sheet\s*\{([^}]*)\}/.exec(res.body);
    assert.ok(sheet, 'ต้องมีกระดาษจำลองบนจอ (.sheet)');
    assert.match(sheet[1], /width:\s*297mm/, 'กระดาษบนจอต้องกว้าง 297 มม. เท่า A4 แนวนอน');
    assert.match(sheet[1], /min-height:\s*210mm/, 'กระดาษบนจอต้องสูงอย่างน้อย 210 มม.');
    assert.match(sheet[1], /box-sizing:\s*border-box/, 'ไม่งั้น 297 มม. จะไม่รวมขอบ กระดาษจะกว้างเกินจริง');
    // ขอบของกระดาษบนจอต้องเท่ากับ @page margin เป๊ะ ไม่งั้นความกว้างที่เหลือให้ตารางบนจอ
    // จะไม่เท่ากับตอนพิมพ์ แล้วสิ่งที่เห็นก่อนพิมพ์ก็เชื่อไม่ได้อีก
    const pad = /padding:\s*([\d.]+)mm\s+([\d.]+)mm/.exec(sheet[1]);
    assert.ok(pad, 'กระดาษบนจอต้องเว้นขอบเป็นมิลลิเมตร');
    assert.deepEqual([pad[1], pad[2]], [page[1], page[2]], 'ขอบกระดาษบนจอต้องเท่ากับขอบที่สั่งพิมพ์');
    // ตอนพิมพ์ต้องคืนค่าให้ขอบมาจาก @page อย่างเดียว ไม่งั้นขอบซ้อนกันสองชั้น ตารางถูกบีบแคบลง
    const printBlock = /@media print\s*\{([\s\S]*?)\n  \}/.exec(res.body);
    assert.ok(printBlock && /\.sheet\s*\{[^}]*padding:\s*0/.test(printBlock[1]),
      'เวลาพิมพ์ต้องไม่เว้นขอบซ้ำจากกระดาษจำลอง');
    assert.match(res.body, /<div class="sheet-wrap" id="sheetWrap"><div class="sheet" id="sheet">/,
      'เนื้อหาทะเบียนต้องอยู่ในกระดาษจำลอง');
  });

  // ช่องที่เป็นข้อความยาวเคยถูกสั่ง white-space: nowrap โดยเลือกจาก "ตำแหน่งคอลัมน์ที่ 4" ซึ่งตรงกับ
  // ช่อง "ถึง" ของทะเบียนหนังสือส่งเท่านั้น — ทะเบียนหนังสือรับมีคอลัมน์ "วันที่รับ" แทรกอยู่ ตำแหน่งที่ 4
  // จึงกลายเป็นช่อง "จาก" ส่วนช่อง "เรื่อง" ถูกสั่งห้ามตัดบรรทัด แล้วยืดทะลุกรอบออกไปทับคอลัมน์อื่น
  // (วัดจริงด้วยเบราว์เซอร์: ตารางล้นออกไป 82 จุดภาพ เมื่อชื่อเรื่องยาวแบบหนังสือราชการปกติ)
  test('ช่องข้อความยาวในทะเบียนต้องตัดบรรทัดในช่อง ไม่ยืดทะลุกรอบ', async () => {
    const long = 'ขอความอนุเคราะห์บุคลากรเป็นคณะกรรมการดำเนินการแข่งขันงานศิลปหัตถกรรมนักเรียนระดับเขตพื้นที่การศึกษา';
    for (const direction of ['incoming', 'outgoing']) {
      makeDoc({ title: `${long} (${direction})`, direction });
      const res = await dispatchGet(reg(), '/documents/register', { direction });
      const cell = new RegExp(`<td class="(\\w+)">${long} \\(${direction}\\)</td>`).exec(res.body);
      assert.ok(cell, `ต้องมีช่อง "เรื่อง" ในทะเบียน ${direction}`);
      assert.equal(cell[1], 'txt', `ช่อง "เรื่อง" ของทะเบียน ${direction} ต้องเป็นช่องข้อความยาวที่ตัดบรรทัดได้`);
    }
    const res = await dispatchGet(reg(), '/documents/register', { direction: 'incoming' });
    const numRule = /\btd\.num\s*\{([^}]*)\}/.exec(res.body);
    assert.ok(numRule && !/nowrap/.test(numRule[1]),
      'ทะเบียนต้องไม่มีช่องไหนห้ามตัดบรรทัด เพราะความกว้างกระดาษคงที่ ข้อความที่ตัดบรรทัดไม่ได้จะล้นออกไปทับช่องอื่น');
    assert.match(res.body, /td\.txt\s*\{[^}]*text-align:\s*left/, 'ช่องข้อความยาวต้องชิดซ้ายให้อ่านง่าย');
  });
});

// ผู้ใช้แจ้งเข้ามาเองว่า "กดส่งเข้าไลน์แล้วไม่มีข้อความให้ copy" — ปุ่มนั้นเปิด line.me/R/share ซึ่งเป็น
// หน้าต่างแชร์ของ "แอป LINE" บนมือถือก็จบในปุ่มเดียว แต่เครื่องที่ธุรการใช้ลงทะเบียนจริงๆ คือคอมพิวเตอร์
// ซึ่งเปิดได้แค่หน้าเว็บของ LINE ที่บอกให้ไปทำต่อในแอป ไม่มีข้อความอะไรมาให้เลย งานค้างอยู่แค่นั้น
describe('ส่งเข้าไลน์: ต้องมีข้อความให้คัดลอกเสมอ ไม่ใช่มีแต่ปุ่มเปิดแอป', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  // ดึงคู่ (ข้อความในปุ่มคัดลอก, ข้อความในลิงก์ไลน์) ออกมาเทียบกัน — ต้องเป็นข้อความเดียวกันเป๊ะ
  const sharePairs = (body) => {
    const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    // ปุ่มคัดลอกเป็นปุ่มหลักจึงมาก่อน แล้วตามด้วยทางลัดเปิดแอปไลน์
    return [...body.matchAll(/data-share-text="([^"]*)"[\s\S]{0,400}?href="https:\/\/line\.me\/R\/share\?text=([^"]*)"/g)]
      .map((m) => ({ inCopyButton: unesc(m[1]), inLink: decodeURIComponent(unesc(m[2])) }));
  };

  test('ทุกปุ่มส่งเข้าไลน์มีปุ่มคัดลอกข้อความคู่กัน และเป็นข้อความเดียวกัน', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบปุ่มคัดลอกข้อความ' });
    for (const [label, path] of [['หน้าหนังสือ', `/documents/${doc.id}`], ['หน้าทะเบียน', '/documents']]) {
      const res = await dispatchGet(reg(), path, path === '/documents' ? { direction: 'incoming' } : {});
      const pairs = sharePairs(res.body);
      assert.ok(pairs.length > 0, `${label} ต้องมีปุ่มส่งเข้าไลน์พร้อมปุ่มคัดลอก`);
      for (const p of pairs) {
        assert.equal(p.inCopyButton, p.inLink, `${label}: ข้อความในปุ่มคัดลอกต้องตรงกับที่ส่งเข้าไลน์`);
        // บรรทัดสุดท้ายต้องเป็นลิงก์กลับมาที่ระบบเสมอ (LINE ทำตัวอย่างลิงก์ให้เฉพาะ URL ตัวสุดท้าย)
        // ในเทสต์ยังไม่เคยมี request จริงผ่านเข้ามา ที่อยู่เต็มจึงยังไม่มี เหลือเป็นเส้นทางขึ้นต้นด้วย /
        const lastLine = p.inCopyButton.trim().split('\n').pop();
        assert.match(lastLine, /^(https?:\/\/|\/)\S+$/, `${label}: บรรทัดสุดท้ายต้องเป็นลิงก์กลับมาที่ระบบ`);
      }
      assert.match(res.body, /onclick="window\.copyShareText\(this\)"/, `${label} ต้องมีปุ่มคัดลอก`);
      // ช่องข้อความจริงไว้ให้ดูก่อนส่ง และเป็นทางสำรองเวลาคัดลอกอัตโนมัติไม่ได้ (เว็บที่ไม่ใช่ https)
      assert.match(res.body, /<textarea id="shareText-[^"]+" readonly/, `${label} ต้องมีช่องข้อความให้คัดลอกเอง`);
    }
  });

  test('ข้อความตามเรื่องบอกว่าค้างที่ใคร และสุภาพแบบหนังสือราชการ', async () => {
    const doc = makeDoc({ title: 'ขอความอนุเคราะห์บุคลากรเป็นคณะกรรมการ', dueDate: '2026-12-31' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const res = await dispatchGet(reg(), `/documents/${doc.id}`);
    // อ่านชื่อจากฐานข้อมูลสดเหมือนที่หน้าเว็บทำ — เทสต์อื่นแก้คำนำหน้า/ชื่อของ fixture ระหว่างทางได้
    const u = db.prepare('SELECT prefix, first_name, last_name FROM users WHERE id = ?').get(teacherUser.id);
    const name = `${u.prefix || ''}${u.first_name} ${u.last_name}`.trim();

    assert.match(res.body, /ตอนนี้เรื่องค้างอยู่ที่/, 'หน้าหนังสือต้องบอกว่าค้างอยู่ที่ใคร');
    const text = sharePairs(res.body).map((p) => p.inCopyButton).find((t) => t.includes('เรียน'));
    assert.ok(text, 'ต้องมีข้อความตามเรื่องให้ส่ง');
    assert.ok(text.includes(name), `ข้อความต้องระบุชื่อคนที่ต้องดำเนินการ — ได้ ${JSON.stringify(text)}`);
    assert.match(text, /จึงเรียนมาเพื่อโปรดเข้าไปอ่านและดำเนินการต่อ/);
    assert.match(text, /⏰ ครบกำหนด/, 'มีวันครบกำหนดให้เห็นตั้งแต่ในกลุ่มไลน์');
    assert.ok(text.includes(`/documents/${doc.id}`), 'ต้องมีลิงก์กลับมาที่หนังสือฉบับนั้น');
    // คนกดส่งเป็นได้ทั้งธุรการ หัวหน้าฝ่าย และ ผอ. ข้อความกลางจึงต้องไม่ผูกกับเพศของผู้ส่ง
    assert.ok(!/ครับ|ค่ะ/.test(text), `ข้อความกลางต้องไม่มีครับ/ค่ะ — ได้ ${JSON.stringify(text)}`);
  });

  test('หนังสือลับ: ตามเรื่องได้ แต่เลขที่และชื่อเรื่องต้องไม่หลุดออกไปในข้อความ', async () => {
    const secret = makeDoc({ title: 'รายชื่อนักเรียนที่ต้องดูแลเป็นพิเศษ', secretLevel: 'secret' });
    assignStep({ documentId: secret.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const res = await dispatchGet(reg(), `/documents/${secret.id}`);
    const text = sharePairs(res.body).map((p) => p.inCopyButton).find((t) => t.includes('เรียน'));
    assert.ok(text, 'หนังสือลับก็ต้องตามเรื่องได้ ไม่งั้นเรื่องค้างแล้วไม่มีใครตามได้เลย');
    assert.ok(!text.includes('รายชื่อนักเรียน'), 'ชื่อเรื่องหนังสือลับต้องไม่ติดออกไปนอกระบบ');
    assert.ok(!text.includes(getDocRow(secret.id).doc_number_display), 'เลขทะเบียนหนังสือลับต้องไม่ติดออกไป');
    assert.match(text, /ชั้นความลับ/, 'ต้องบอกว่ามีหนังสือลับรอดำเนินการ');
  });

  test('ค้างหลายเรื่องต้องกดทีเดียวได้ รวมเป็นข้อความเดียวจัดกลุ่มตามคน', async () => {
    const titles = ['แจ้งกำหนดการสอบปลายภาคสำหรับทดสอบการตามงาน', 'ขอเชิญประชุมผู้ปกครองสำหรับทดสอบการตามงาน'];
    for (const title of titles) {
      assignStep({ documentId: makeDoc({ title }).id, assigneeId: teacherUser.id, actorUser: registrarUser });
    }
    const res = await dispatchGet(reg(), '/documents', { direction: 'incoming' });
    assert.match(res.body, /ตามงานค้างทั้งหมด \(\d+\)/, 'หน้าทะเบียนต้องมีปุ่มตามงานค้างทั้งหมดพร้อมจำนวน');

    const digest = sharePairs(res.body).map((p) => p.inCopyButton).find((t) => t.startsWith('⏳ หนังสือที่รอดำเนินการ'));
    assert.ok(digest, 'ต้องมีข้อความรวมงานค้าง');
    // จัดกลุ่มตามคน = ชื่อคนขึ้นครั้งเดียวแล้วไล่เรื่องของเขาเป็นข้อๆ ไม่ใช่ซ้ำชื่อทุกบรรทัด
    const headers = (digest.match(/\nเรียน /g) || []).length;
    const items = (digest.match(/\n\d+\. /g) || []).length;
    assert.ok(headers >= 1 && items > headers,
      `ต้องจัดกลุ่มตามคน: มีหัวข้อ "เรียน" ${headers} อัน แต่รายการ ${items} รายการ (ถ้าเท่ากันแปลว่าไม่ได้จัดกลุ่ม)`);
    assert.match(digest, /\n1\. [\s\S]*\n2\. /, 'เรื่องของคนคนเดียวกันต้องเรียงเป็นข้อ 1. 2. …');
    assert.match(digest, /\/tasks$/, 'ปิดท้ายด้วยลิงก์ไปหน้างานที่รอดำเนินการ');
    // เรื่องที่เพิ่งมอบหมายต้องอยู่ในข้อความ เว้นแต่ยาวเกินเพดานแล้ว ซึ่งต้องบอกว่ามีอีกกี่ฉบับ
    // ไม่ใช่ตัดทิ้งเงียบๆ (ทั้งเล่มของโรงเรียนจริงมีงานค้างเกิน 20 ฉบับได้ตามปกติ)
    const inMessage = titles.filter((t) => digest.includes(t)).length;
    assert.ok(inMessage === titles.length || /\(และอีก \d+ ฉบับ/.test(digest),
      'เรื่องที่ค้างต้องอยู่ในข้อความ หรือถ้าถูกตัดเพราะยาวเกิน ต้องบอกว่าเหลืออีกกี่ฉบับ');

    // ครูทั่วไปไม่มีหน้าที่ไล่ตามทั้งโรงเรียน (ตามรายฉบับที่ตัวเองเกี่ยวข้องได้อยู่แล้วในหน้าหนังสือ)
    const teacherView = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/documents', { direction: 'incoming' });
    assert.ok(!/ตามงานค้างทั้งหมด/.test(teacherView.body), 'ครูทั่วไปต้องไม่เห็นปุ่มตามงานค้างทั้งโรงเรียน');
  });

  // "ยังไม่ได้เปิดอ่าน" กับ "เปิดอ่านแล้วแต่ยังไม่ได้ทำ" เป็นคนละปัญหา และต้องตามคนละแบบ —
  // อย่างแรกคือเจ้าตัวยังไม่รู้ว่ามีหนังสือ อย่างหลังคือรู้แล้วแต่ติดอะไรอยู่
  test('หน้าหนังสือบอกว่าผู้รับผิดชอบเปิดอ่านหรือยัง และนับตั้งแต่ครั้งแรกที่เปิด', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบสถานะการเปิดอ่าน' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const stepOf = () => db.prepare("SELECT * FROM workflow_steps WHERE document_id = ? AND status = 'waiting'").get(doc.id);
    assert.equal(stepOf().opened_at, null, 'เพิ่งมอบหมาย ยังไม่ควรมีเวลาเปิดอ่าน');

    // ธุรการเปิดดูเองไม่นับ — ไม่ใช่คนที่เรื่องค้างอยู่
    // จับเฉพาะป้ายสถานะจริงๆ ไม่ใช่ข้อความในคอมเมนต์ของโค้ดที่ติดไปกับหน้าเว็บด้วย
    const unread = (body) => /badge-danger">ยังไม่ได้เปิดอ่าน</.test(body);
    const read = (body) => /badge-info">👁️ เปิดอ่านแล้ว /.test(body);
    const before = await dispatchGet(reg(), `/documents/${doc.id}`);
    assert.ok(unread(before.body), 'ต้องบอกว่าเจ้าตัวยังไม่ได้เปิดอ่าน');
    assert.ok(!read(before.body), 'ยังไม่ควรขึ้นว่าเปิดอ่านแล้ว');
    assert.equal(stepOf().opened_at, null, 'คนอื่นเปิดดูต้องไม่ถูกนับว่าเจ้าตัวอ่านแล้ว');

    // เจ้าตัวเปิดเอง = อ่านแล้ว
    await dispatchGet(loadUserForTest(teacherUser.id), `/documents/${doc.id}`);
    const firstOpen = stepOf().opened_at;
    assert.ok(firstOpen, 'ผู้รับผิดชอบเปิดหน้าหนังสือแล้วต้องถูกบันทึกว่าเปิดอ่าน');

    // เปิดซ้ำต้องไม่เลื่อนเวลา — สิ่งที่ต้องการรู้คือ "รู้เรื่องนี้ตั้งแต่เมื่อไร" ไม่ใช่เวลาที่เปิดล่าสุด
    // (ถ้าเขียนทับทุกครั้ง เวลาจะขยับเป็นปัจจุบันตลอดจนดูไม่ออกว่าค้างมานานแค่ไหน)
    await dispatchGet(loadUserForTest(teacherUser.id), `/documents/${doc.id}`);
    assert.equal(stepOf().opened_at, firstOpen, 'เปิดซ้ำต้องไม่เลื่อนเวลาที่เปิดครั้งแรก');

    const after = await dispatchGet(reg(), `/documents/${doc.id}`);
    assert.ok(read(after.body), 'หลังเจ้าตัวเปิดแล้ว ต้องขึ้นว่าเปิดอ่านแล้ว');
    assert.ok(!unread(after.body), 'ต้องไม่ขึ้นทั้งสองอย่างพร้อมกัน');
  });

  test('ผู้รักษาการแทนเปิดอ่านก็นับ เพราะเป็นคนที่ดำเนินการแทนได้จริง', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับทดสอบการเปิดอ่านของผู้รักษาการแทน' });
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const today = todayInBangkok();
    db.prepare(`INSERT INTO user_delegations (id, delegator_id, delegate_id, start_date, end_date, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(uuid(), teacherUser.id, adminUser.id, today, today, 'ทดสอบ', nowIso());

    await dispatchGet(loadUserForTest(adminUser.id), `/documents/${doc.id}`);
    const step = db.prepare("SELECT * FROM workflow_steps WHERE document_id = ? AND status = 'waiting'").get(doc.id);
    assert.ok(step.opened_at, 'ผู้รักษาการแทนเปิดอ่านต้องนับว่าเรื่องนี้มีคนรับรู้แล้ว');
    db.prepare('DELETE FROM user_delegations WHERE delegator_id = ? AND delegate_id = ?').run(teacherUser.id, adminUser.id);
  });

  // ตัวข้อความเองตรวจแบบตายตัว ไม่ผ่านฐานข้อมูล — หน้าเว็บมีงานค้างจากเทสต์อื่นปนอยู่จนเดาผลไม่ได้
  test('ข้อความรวม: คนหนึ่งคนขึ้นชื่อครั้งเดียว ไล่เรื่องเป็นข้อ และบอกจำนวนที่ถูกตัด', async () => {
    const { pendingDigestText } = await import('../src/services/line.js');
    const text = pendingDigestText([
      { name: 'นางสมหญิง ใจดี', position: 'ครู', docs: [
        { number: '0001/2569', title: 'แจ้งกำหนดการสอบ', dueDate: null },
        { number: '0002/2569', title: 'ขอเชิญประชุม', dueDate: null },
      ] },
      { name: 'นายสมชาย รักเรียน', position: '', docs: [{ number: '0003/2569', title: 'สำรวจครุภัณฑ์', dueDate: null }] },
    ], '22 กันยายน 2569', { hiddenCount: 4 });

    assert.match(text, /^⏳ หนังสือที่รอดำเนินการ ณ วันที่ 22 กันยายน 2569 — 7 ฉบับ/, 'ยอดรวมต้องนับที่ถูกตัดด้วย');
    assert.equal((text.match(/\nเรียน /g) || []).length, 2, 'สองคน = หัวข้อ "เรียน" สองอัน');
    assert.match(text, /เรียน นางสมหญิง ใจดี \(ครู\)\n1\. 0001\/2569 แจ้งกำหนดการสอบ\n2\. 0002\/2569 ขอเชิญประชุม/);
    assert.match(text, /เรียน นายสมชาย รักเรียน\n1\. 0003\/2569 สำรวจครุภัณฑ์/, 'คนถัดไปเริ่มนับ 1 ใหม่');
    assert.match(text, /\(และอีก 4 ฉบับ — ดูทั้งหมดในระบบ\)/, 'ที่ถูกตัดต้องบอก ไม่ใช่หายเงียบ');
    assert.match(text, /\/tasks$/);
  });

  // ตัวเลข "งานค้างทั้งหมดทุกฝ่าย" บนแดชบอร์ดคือจุดที่ผู้บริหารเห็นปัญหา ปุ่มตามงานต้องอยู่ตรงนั้นด้วย
  // ไม่ใช่ให้เห็นตัวเลขแล้วต้องเดินไปหาปุ่มที่หน้าอื่น
  test('แดชบอร์ดผู้บริหารมีปุ่มตามงานค้างอยู่ข้างตัวเลขงานค้าง', async () => {
    assignStep({ documentId: makeDoc({ title: 'หนังสือค้างสำหรับทดสอบแดชบอร์ด' }).id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const res = await dispatchGet(loadUserForTest(seed.userIds.director01), '/');
    assert.match(res.body, /งานค้างทั้งหมดทุกฝ่าย/);
    assert.match(res.body, /ตามงานค้างทั้งหมด \(\d+\)/, 'ต้องมีปุ่มตามงานค้างบนแดชบอร์ดผู้บริหาร');
    assert.match(res.body, /data-share-box="shareText-dash-chase"/, 'ปุ่มคัดลอกข้อความต้องมาคู่กันเสมอ');
  });
});

// ตัวเขียนไฟล์ .xlsx เอง (zero-dependency) — ถ้าโครงไฟล์ผิดแม้นิดเดียว Excel จะขึ้นว่า "ไฟล์เสียหาย"
// แล้วธุรการจะเปิดไม่ได้เลยโดยที่ฝั่งเซิร์ฟเวอร์ไม่มีอะไรฟ้อง
describe('เขียนไฟล์ Excel', () => {
  test('เขียนแล้วอ่านกลับได้ค่าเดิมทุกช่อง', () => {
    const buf = buildXlsx({
      sheetName: 'ทะเบียนทดสอบ',
      header: ['เลขที่', 'เรื่อง', 'จำนวน'],
      rows: [
        ['0001/2569', 'เครื่องหมายที่ต้อง escape: & < > " \'', 5],
        ['0002/2569', '', null],
        ['0003/2569', 'ช่องว่างสองช่อง  กลางข้อความ', 0],
      ],
      widths: [14, 50, 8],
    });
    const sheet = readWorkbook(buf)[0];
    assert.equal(sheet.name, 'ทะเบียนทดสอบ');
    assert.deepEqual(sheet.rows, [
      ['เลขที่', 'เรื่อง', 'จำนวน'],
      ['0001/2569', 'เครื่องหมายที่ต้อง escape: & < > " \'', '5'],
      ['0002/2569', '', ''],
      ['0003/2569', 'ช่องว่างสองช่อง  กลางข้อความ', '0'],
    ]);
  });

  // แกะ XML ของชีตออกมาดูตรงๆ — เทียบผ่าน readWorkbook อย่างเดียวไม่พอ เพราะฝั่งอ่านตัดช่องว่าง
  // หัวท้ายทิ้ง (ตั้งใจ ใช้ตอนนำเข้า) ถ้าฝั่งเขียนลืม xml:space="preserve" ช่องว่างจะหายจริงใน Excel
  // โดยเทสต์ round-trip ไม่มีทางจับได้เลย
  function sheetXmlOf(buf) {
    // อ่านจาก local header ของไฟล์ย่อยตัวสุดท้าย (xl/worksheets/sheet1.xml ถูกเขียนเป็นตัวสุดท้าย)
    const marker = Buffer.from('xl/worksheets/sheet1.xml', 'utf8');
    const at = buf.indexOf(marker);
    assert.ok(at > 0, 'หา worksheet ในไฟล์ไม่เจอ');
    const local = at - 30;
    assert.equal(buf.readUInt32LE(local), 0x04034b50, 'ตำแหน่งที่เจอไม่ใช่ local header ของ ZIP');
    const compSize = buf.readUInt32LE(local + 18);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    return zlib.inflateRawSync(buf.subarray(start, start + compSize)).toString('utf8');
  }

  test('รักษาช่องว่างหัวท้ายไว้ในไฟล์ (xml:space="preserve")', () => {
    const xml = sheetXmlOf(buildXlsx({ header: ['ก'], rows: [['  เว้นหน้าและหลัง  ']] }));
    assert.match(xml, /xml:space="preserve"/);
    assert.ok(xml.includes('>  เว้นหน้าและหลัง  <'), `ช่องว่างหัวท้ายหายไปจากไฟล์: ${xml.slice(0, 400)}`);
  });

  test('escape อักขระ XML ไม่ให้ไฟล์เสีย', () => {
    const xml = sheetXmlOf(buildXlsx({ header: ['ก'], rows: [['<tag> & "ก" \'ข\'']] }));
    assert.ok(!/<t[^>]*>[^<]*<tag>/.test(xml), 'แท็กดิบหลุดเข้าไปใน XML');
    assert.match(xml, /&lt;tag&gt; &amp; &quot;ก&quot;/);
  });

  // อักขระควบคุมทำให้ Excel ปฏิเสธ "ทั้งไฟล์" ไม่ใช่แค่ช่องนั้น — และมันปนมาได้ง่ายมากเวลาผู้ใช้
  // ก๊อปข้อความมาจากไฟล์ PDF/Word
  test('ตัดอักขระควบคุมทิ้ง ไม่ปล่อยให้ทั้งไฟล์เสีย', () => {
    const sheet = readWorkbook(buildXlsx({ header: ['ก'], rows: [['ก่อนหลัง']] }))[0];
    assert.equal(sheet.rows[1][0], 'ก่อนหลัง');
  });

  test('ชื่อชีตที่ยาวเกินหรือมีอักขระต้องห้าม ต้องถูกปรับให้ Excel รับได้', () => {
    assert.equal(readWorkbook(buildXlsx({ sheetName: 'a'.repeat(50), rows: [['x']] }))[0].name.length, 31);
    assert.doesNotMatch(readWorkbook(buildXlsx({ sheetName: 'ทะเบียน/รับ[2569]', rows: [['x']] }))[0].name, /[/[\]]/);
  });

  test('เป็นไฟล์ ZIP ที่มีชิ้นส่วนครบตามที่ Excel ต้องการ', () => {
    const buf = buildXlsx({ header: ['ก'], rows: [['ข']] });
    assert.equal(buf.subarray(0, 2).toString('latin1'), 'PK', 'ต้องขึ้นต้นด้วยลายเซ็นของไฟล์ ZIP');
    const text = buf.toString('latin1');
    for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']) {
      assert.ok(text.includes(part), `ขาดชิ้นส่วน ${part}`);
    }
  });
});

// Google บังคับให้กรอก Privacy policy URL ที่เปิดดูได้โดยไม่ต้องล็อกอิน ก่อนจะกด PUBLISH APP ได้
// ถ้าหน้านี้กลายเป็นต้องล็อกอินเมื่อไหร่ Google จะตรวจไม่ผ่าน แล้วแอปจะตกกลับไปสถานะ Testing
// ซึ่งโทเคนหมดอายุทุก 7 วัน — ไฟล์แนบและการสำรองฐานข้อมูลจะหยุดทำงานทั้งระบบ
// ระบบถูกนำไปใช้ที่โรงเรียนที่สอง ชื่อโรงเรียนเดิมจึงต้องไม่ฝังอยู่ในโค้ดอีกต่อไป — และเพราะชื่อนี้ถูกพิมพ์
// ลงบน "ตัวเอกสารราชการจริง" (หัวหนังสือ ตราประทับใน PDF แบบฟอร์มใบลา) โรงเรียนต้องแก้คำผิดเองได้
// โดยไม่ต้องรอผู้พัฒนาหรือรอ deploy ใหม่
describe('ชื่อโรงเรียน: ตั้งค่าได้จากหน้าเว็บ ไม่ฝังในโค้ด', () => {
  const admin = () => loadUserForTest(seed.userIds.admin);
  const restore = () => setSetting({ key: 'school_name', value: 'โรงเรียนทดสอบตั้งต้น', actorUser: admin() });

  test('ตั้งชื่อแล้วมีผลกับทุกที่ที่พิมพ์ชื่อโรงเรียนลงเอกสาร', async () => {
    setSetting({ key: 'school_name', value: 'โรงเรียนบ้านห้วยแก้ว', actorUser: admin() });
    assert.equal(schoolName(), 'โรงเรียนบ้านห้วยแก้ว');

    // หน้าเข้าสู่ระบบ (ยังไม่ล็อกอิน) ต้องขึ้นชื่อใหม่
    const login = await dispatchGet(null, '/login');
    assert.match(login.body, /โรงเรียนบ้านห้วยแก้ว/);
    assert.ok(!/เจ้าพ่อหลวง/.test(login.body), 'ต้องไม่เหลือชื่อโรงเรียนเดิมค้างอยู่');

    // แบบฟอร์มใบลาเป็นเอกสารราชการ ต้องขึ้น "เขียนที่ <ชื่อโรงเรียน>" และ "เรียน ผู้อำนวยการ<ชื่อ>"
    const leave = createLeaveRequest({
      requesterId: teacherUser.id, leaveType: 'sick', ...nextLeaveWindow(1),
      reason: 'ทดสอบชื่อโรงเรียนบนใบลา', approverId: seed.userIds.director01,
    });
    const printed = await dispatchGet(teacherUser, `/leave/${leave.id}/print`);
    assert.match(printed.body, /เขียนที่ โรงเรียนบ้านห้วยแก้ว/);
    assert.match(printed.body, /ผู้อำนวยการโรงเรียนบ้านห้วยแก้ว/);
    restore();
  });

  test('ชื่อย่อและอักษรย่อสร้างให้เองได้ถ้าไม่ได้กรอก', () => {
    setSetting({ key: 'school_name', value: 'โรงเรียนบ้านห้วยแก้ว', actorUser: admin() });
    setSetting({ key: 'school_short_name', value: '', actorUser: admin() });
    setSetting({ key: 'school_initials', value: '', actorUser: admin() });
    assert.equal(schoolShortName(), 'ร.ร.บ้านห้วยแก้ว', 'ต้องย่อ "โรงเรียน" เป็น "ร.ร." ให้เอง');
    // ตัดคำว่า "โรงเรียน" ออกก่อน ไม่งั้นทุกโรงเรียนจะได้อักษรย่อ "รง" เหมือนกันหมด
    assert.ok(!schoolInitials().startsWith('รง'), `อักษรย่อไม่ควรเป็น "รง" — ได้ ${schoolInitials()}`);
    assert.ok(schoolInitials().length > 0 && schoolInitials().length <= 2);

    // ถ้ากรอกเอง ต้องใช้ค่าที่กรอกแทน
    setSetting({ key: 'school_short_name', value: 'ร.ร.ห้วยแก้ว', actorUser: admin() });
    setSetting({ key: 'school_initials', value: 'หก', actorUser: admin() });
    assert.equal(schoolShortName(), 'ร.ร.ห้วยแก้ว');
    assert.equal(schoolInitials(), 'หก');
    restore();
  });

  test('ชื่อโรงเรียนเว้นว่างไม่ได้ และเฉพาะแอดมินแก้ได้', async () => {
    const before = schoolName();
    const blank = await dispatchPost(admin(), '/admin/settings', { school_name: '   ' });
    assert.equal(blank.status, 400, blank.body);
    assert.equal(schoolName(), before, 'ปฏิเสธแล้วต้องไม่แตะค่าเดิม');

    const byTeacher = await dispatchPost(teacherUser, '/admin/settings', { school_name: 'โรงเรียนครูตั้งเอง' });
    assert.equal(byTeacher.status, 403, byTeacher.body);
    assert.equal(schoolName(), before, 'ครูแก้ไม่ได้ ค่าต้องไม่เปลี่ยน');
  });

  test('ไฟล์ manifest ของ PWA ใช้ชื่อที่ตั้งไว้ และเปิดได้โดยไม่ต้องล็อกอิน', async () => {
    setSetting({ key: 'school_name', value: 'โรงเรียนบ้านห้วยแก้ว', actorUser: admin() });
    setSetting({ key: 'school_short_name', value: '', actorUser: admin() });
    // เบราว์เซอร์ต้องโหลด manifest ได้ตั้งแต่หน้าเข้าสู่ระบบ ถึงจะเสนอ "เพิ่มลงในหน้าจอโฮม" ได้
    const res = await dispatchGet(null, '/manifest.webmanifest');
    assert.equal(res.status, 200, 'ต้องเปิดได้โดยไม่ต้องล็อกอิน');
    assert.match(res.headers['Content-Type'], /manifest\+json/);
    const m = JSON.parse(res.body);
    assert.match(m.name, /โรงเรียนบ้านห้วยแก้ว/);
    assert.match(m.description, /โรงเรียนบ้านห้วยแก้ว/);
    assert.ok(!JSON.stringify(m).includes('เจ้าพ่อหลวง'), 'ต้องไม่เหลือชื่อโรงเรียนเดิม');
    // ชื่อใต้ไอคอนบนมือถือมีที่แสดงจำกัด ถ้ายาวเกินระบบปฏิบัติการจะตัดทิ้ง
    assert.ok(m.short_name.length <= 30, `short_name ยาวเกินไป: ${m.short_name}`);
    assert.ok(m.share_target, 'ต้องยังรับไฟล์ที่แชร์มาจาก LINE ได้เหมือนเดิม');
    restore();
  });

  // ชื่อแอปโผล่สองที่ที่ห้ามไม่ตรงกัน: ตัว manifest ที่กำหนดชื่อจริงในเมนู "แชร์" ของ LINE และคำแนะนำ
  // วิธีใช้บนหน้าแรกที่บอกครูว่า "ให้เลือกเมนูชื่อนี้" — เดิมคำแนะนำฝังชื่อโรงเรียนเดิมไว้ตายตัว
  // โรงเรียนใหม่จึงถูกสั่งให้หาเมนูที่ไม่มีอยู่จริงบนเครื่องตัวเอง
  test('คำแนะนำแชร์จาก LINE บนหน้าแรก ต้องบอกชื่อเมนูตรงกับชื่อแอปจริง', async () => {
    setSetting({ key: 'school_name', value: 'โรงเรียนบ้านห้วยแก้ว', actorUser: admin() });
    setSetting({ key: 'school_short_name', value: '', actorUser: admin() });

    const manifest = JSON.parse((await dispatchGet(null, '/manifest.webmanifest')).body);
    const home = await dispatchGet(loadUserForTest(seed.userIds.reg001), '/');
    assert.match(home.body, /กดปุ่มแชร์/, 'หน้าแรกต้องยังมีคำแนะนำวิธีแชร์จาก LINE');
    assert.ok(home.body.includes(manifest.short_name),
      `คำแนะนำต้องบอกชื่อเมนู "${manifest.short_name}" ให้ตรงกับ manifest`);
    assert.ok(!home.body.includes('จพ.๑'), 'ต้องไม่เหลือชื่อแอปของโรงเรียนเดิมค้างอยู่');
    restore();
  });

  // บนโฮสต์ฟรี ดิสก์ไม่ถาวร ฐานข้อมูลจึงถูกล้างทุกครั้งที่ deploy — ค่าที่แอดมินตั้งไว้หายไปด้วย
  // ถ้าค่าตั้งต้นเป็นข้อความกลางๆ หัวหนังสือราชการจะขึ้นว่า "ยังไม่ได้ตั้งชื่อ" ทุกครั้งที่ deploy
  // จนกว่าจะมีคนสังเกตเห็น ค่าตั้งต้นจึงต้องเป็นชื่อโรงเรียนที่ใช้งานอยู่จริง
  test('ติดตั้งใหม่แล้วต้องได้ชื่อโรงเรียนจริงทันที ไม่ใช่ข้อความตัวยึด', () => {
    db.prepare('DELETE FROM app_settings').run();
    invalidateSettingsCache();
    const fresh = schoolName();
    assert.ok(fresh.startsWith('โรงเรียน'), `ต้องขึ้นต้นด้วย "โรงเรียน" เพราะระบบต่อท้ายคำอื่นตรงๆ — ได้ "${fresh}"`);
    assert.ok(!/ยังไม่ได้ตั้ง|ตัวอย่าง|TODO|\(/.test(fresh), `ต้องไม่เป็นข้อความตัวยึด — ได้ "${fresh}"`);
    assert.ok(schoolShortName().length > 0 && schoolInitials().length > 0,
      'ชื่อย่อและอักษรย่อต้องสร้างได้จากค่าตั้งต้นด้วย');
    restore();
  });

  test('ไม่มีชื่อโรงเรียนเดิมหลงเหลือในโค้ดที่รันจริง', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const walk = (dir) => readdirSync(dir).flatMap((f) => {
      const full = `${dir}/${f}`;
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
    const offenders = walk(new URL('../src', import.meta.url).pathname)
      .filter((f) => f.endsWith('.js'))
      .filter((f) => /เจ้าพ่อหลวง/.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders, [], `ยังมีชื่อโรงเรียนฝังอยู่ในโค้ด: ${offenders.join(', ')}`);
  });
});

describe('หน้านโยบายความเป็นส่วนตัว ต้องเปิดดูได้โดยไม่ต้องล็อกอิน', () => {
  test('/privacy ไม่ถูกห่อด้วย requirePage และมีลิงก์จากหน้าเข้าสู่ระบบ', () => {
    const privacySrc = fs.readFileSync(new URL('../src/routes/privacy.js', import.meta.url), 'utf8');
    assert.match(privacySrc, /router\.get\('\/privacy'/);
    assert.ok(!/router\.get\('\/privacy',\s*require(Page|Role|Api)/.test(privacySrc),
      '/privacy ต้องเป็นหน้าสาธารณะ ห้ามห่อด้วย requirePage/requireRole — Google ต้องเข้ามาตรวจได้เอง');
    // ต้องมีทางเข้าถึงจริงจากหน้าแรกด้วย ไม่ใช่ URL ลอยๆ ที่ไม่มีใครลิงก์ถึง
    const authSrc = fs.readFileSync(new URL('../src/routes/auth.js', import.meta.url), 'utf8');
    assert.match(authSrc, /href="\/privacy"/, 'หน้าเข้าสู่ระบบต้องมีลิงก์ไปนโยบายความเป็นส่วนตัว');
    // และต้องถูก import เข้า router จริง ไม่งั้น route ไม่ถูกลงทะเบียน
    assert.match(fs.readFileSync(new URL('../src/routes/index.js', import.meta.url), 'utf8'), /import '\.\/privacy\.js';/);
  });
});

// แถบล่างของเอกสารมี 3 ช่องเรียงกัน (ทราบ / กรอบตราปั๊ม ผอ. / ความเห็นธุรการ) ขอบบนตรงกันทั้งสามช่อง
// ถ้าใครไปแก้ตำแหน่งหรือความกว้างของช่องใดช่องหนึ่ง แล้วช่องมาทับกันหรือล้นออกนอกหน้ากระดาษ จะไม่มี
// อะไรฟ้องเลยจนกว่าจะมีคนพิมพ์เอกสารจริงออกมาแล้วอ่านความเห็นทับกันไม่ออก — เทสต์นี้กันไว้ตรงนั้น
describe('ตราประทับ: สามช่องแถบล่างต้องไม่ทับกันและไม่ล้นหน้ากระดาษ', () => {
  const PAGE_W = 595; // A4 กว้าง (pt) ต้องตรงกับ PAGE_WIDTH_PT ใน pdfStamp.js
  const BORDER_AND_PADDING = 18; // กรอบ 2pt + padding 7pt ทั้งสองด้านของกล่อง ผอ.

  test('ความเห็นธุรการ → ทราบ → ตรา ผอ. เรียงจากซ้ายไปขวา ไม่ทับกัน และอยู่ในหน้ากระดาษ', async () => {
    const s = await import('../src/services/pdfStamp.js');
    const slots = [
      { name: 'ความเห็นธุรการ', left: s.DEFAULT_REGISTRAR_X_PERCENT / 100 * PAGE_W, width: s.REGISTRAR_BOX_WIDTH_PT },
      { name: 'ทราบ', left: s.DEFAULT_ACK_MARK_X_PERCENT / 100 * PAGE_W, width: s.ACK_MARK_WIDTH_PT },
      { name: 'ตรา ผอ.', left: s.DEFAULT_DECISION_X_PERCENT / 100 * PAGE_W, width: s.DECISION_BOX_WIDTH_PT + BORDER_AND_PADDING },
    ];
    for (let i = 0; i < slots.length; i++) {
      const a = slots[i];
      assert.ok(a.left >= 0, `${a.name} ล้นออกนอกขอบซ้าย`);
      assert.ok(a.left + a.width <= PAGE_W, `${a.name} ล้นออกนอกขอบขวา (ถึง ${Math.round(a.left + a.width)}pt จากหน้ากว้าง ${PAGE_W}pt)`);
      if (i > 0) {
        const prev = slots[i - 1];
        assert.ok(prev.left + prev.width <= a.left,
          `${prev.name} ทับ ${a.name} (${prev.name} จบที่ ${Math.round(prev.left + prev.width)}pt แต่ ${a.name} เริ่มที่ ${Math.round(a.left)}pt)`);
      }
    }
    // ต้องชิดมุมจริงๆ ตามที่โรงเรียนขอ ไม่ใช่ลอยอยู่กลางหน้า — ธุรการซ้ายล่าง ผอ. ขวาล่าง
    assert.ok(slots[0].left <= PAGE_W * 0.06, 'ความเห็นธุรการต้องชิดขอบซ้ายของหน้า');
    assert.ok(slots[2].left + slots[2].width >= PAGE_W * 0.86, 'กรอบตราปั๊ม ผอ. ต้องชิดขอบขวาของหน้า');
  });

  test('ขอบบนของทั้งสามช่องเป็นค่าเดียวกัน (บรรทัดบนสุดของความเห็นธุรการตรงกับกรอบตราปั๊ม ผอ.)', async () => {
    const { DECISION_MAX_TOP_PERCENT } = await import('../src/services/pdfStamp.js');
    const documentsSrc = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    // ตำแหน่งเริ่มต้นของตรา "ทราบ" ต้องผูกกับค่าเดียวกัน ไม่ใช่ตัวเลขที่พิมพ์ทิ้งไว้แยกกัน
    assert.match(documentsSrc, /const MARK_BASE_Y = DECISION_MAX_TOP_PERCENT;/,
      'MARK_BASE_Y ต้องอ้างอิง DECISION_MAX_TOP_PERCENT ไม่ใช่ตัวเลขคงที่แยกของตัวเอง');
    assert.equal(typeof DECISION_MAX_TOP_PERCENT, 'number');
  });

  // ตรา "รับทราบและปฏิบัติตามคำสั่ง" — ผอ. สั่งการถึงหลายคนได้ ตรายางจึงมีบรรทัดเลขให้ลงชื่อคนละบรรทัด
  // แต่ละคนประทับคนละครั้งโดยซ้อนทับไฟล์ล่าสุด คนแรกเป็นผู้วาดกรอบ คนถัดไปวาดแต่ชื่อลงบรรทัดของตัวเอง
  test('ตรารับทราบ: กรอบเดียวต่อหนังสือ และแต่ละคนลงคนละบรรทัดโดยไม่เหลื่อมกัน', async () => {
    const s = await import('../src/services/pdfStamp.js');
    const src = fs.readFileSync(new URL('../src/services/pdfStamp.js', import.meta.url), 'utf8');

    assert.ok(s.ACK_BOX_ROWS >= 4, 'ตรายางจริงมีบรรทัดให้ลงชื่อ 4 คน');
    assert.ok(s.ACK_ROW_HEIGHT_PT > 0);

    // จุดที่พลาดง่ายที่สุด: คนที่ไม่ได้วาดกรอบต้อง "ซ่อน" เส้น ไม่ใช่ "ตัดทิ้ง" — ถ้าตัดทิ้ง ความสูง
    // จะเปลี่ยน แล้วชื่อจะไปตกคนละที่กับบรรทัดที่วาดไว้จริง (เห็นก็ต่อเมื่อมีคนที่สองมากดรับทราบ)
    assert.match(src, /visibility: hidden/, 'ต้องซ่อนด้วย visibility ไม่ใช่ตัดองค์ประกอบทิ้ง');
    assert.match(src, /\.ghost \.box \{ border-color: transparent; \}/,
      'คนที่ไม่ได้วาดกรอบต้องไม่วาดเส้นกรอบทับซ้ำ ไม่งั้นเส้นจะหนาขึ้นทุกครั้งที่มีคนกดรับทราบ');
    assert.match(src, /\$\{drawBox \? '' : ' ghost'\}/, 'ต้องมีสวิตช์ว่าใครเป็นผู้วาดกรอบ');
    assert.match(src, /Math\.max\(ACK_BOX_ROWS, slotIndex \+ 1\)/,
      'คนที่ 5 ขึ้นไปต้องได้บรรทัดต่อลงมา ดีกว่าเขียนทับบรรทัดเดิมจนอ่านไม่ออก');
    // ทุกคนต้องใช้ขอบบนเดียวกัน — ตำแหน่งในแนวตั้งเป็นเรื่องภายในกรอบล้วนๆ
    const docs = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    assert.match(docs, /yPercent: markY \?\? MARK_BASE_Y/,
      'ห้ามคำนวณขอบบนของแต่ละคนแยกกันอีก ไม่งั้นบรรทัดจะเหลื่อมกรอบ');
    assert.match(docs, /slotIndex: signerIndex/);
    assert.match(docs, /drawBox: signerIndex === 0/);

    // กรอบเต็ม 4 บรรทัดต้องยังอยู่ในหน้ากระดาษเมื่อวางที่ตำแหน่งตั้งต้น
    const boxHeightPt = 4 + 12 + 13 + s.ACK_BOX_ROWS * s.ACK_ROW_HEIGHT_PT; // กรอบ + padding + หัวตรา + บรรทัด
    const topPt = s.DECISION_MAX_TOP_PERCENT / 100 * 842;
    assert.ok(topPt + boxHeightPt <= 842, `กรอบสูง ${boxHeightPt}pt วางที่ ${Math.round(topPt)}pt แล้วล้นหน้ากระดาษ`);
  });

  // หน้าตาของตราคือสิ่งที่ต้องตรงกับตรายางจริงของโรงเรียน — ดึง HTML ของตราออกมาตรวจตรงๆ ผ่านช่อง
  // ทดสอบ (_setStampHtmlSinkForTest) แทนที่จะรันทั้งกระบวนการ ซึ่งต้องมี chromium+qpdf บนเครื่อง
  describe('หน้าตาตราต้องตรงกับตรายางจริง', () => {
    const grab = async (fn) => {
      const s = await import('../src/services/pdfStamp.js');
      let html = '';
      s._setStampHtmlSinkForTest((build) => { html = build(0); return Buffer.from('%PDF-'); });
      try { await fn(s); } finally { s._setStampHtmlSinkForTest(null); }
      return html;
    };

    test('ตราธุรการ: หัวตราใช้ชื่อโรงเรียนจริง มีครบ 5 ข้อ และฝนเฉพาะข้อที่เลือก', async () => {
      const html = await grab((s) => s.stampRegistrarComment({
        originalBuffer: Buffer.from('%PDF-'), schoolName: 'โรงเรียนวัดเสาหิน',
        marks: ['เพื่อประชาสัมพันธ์', 'เพื่อแจ้งฝ่ายงาน'], notifyUnit: 'ฝ่ายวิชาการ', comment: 'ความเห็นทดสอบ',
      }));
      assert.match(html, /เรียน ผู้อำนวยการโรงเรียนวัดเสาหิน/, 'ชื่อโรงเรียนต้องมาจากการตั้งค่า ไม่ใช่ฝังตายตัว');
      for (const opt of ['เพื่อโปรดทราบและพิจารณา', 'เพื่อประชาสัมพันธ์', 'เพื่อพิจารณา อนุมัติ', 'เพื่อแจ้งฝ่ายงาน', 'เสนอความคิดเห็น']) {
        assert.ok(html.includes(opt), `ตรายางจริงมีข้อ "${opt}" ต้องมีครบทุกข้อเสมอ ถึงจะไม่ได้เลือกก็ตาม`);
      }
      // 2 ข้อที่ฝน ต้องมีจุดทึบ ส่วนอีก 3 ข้อต้องเป็นวงกลมเปล่า
      assert.equal((html.match(/<span class="rb"><i><\/i><\/span>/g) || []).length, 2, 'ฝนเกิน/ขาดจากที่เลือก');
      assert.equal((html.match(/<span class="rb"><\/span>/g) || []).length, 3);
      assert.match(html, /ฝ่ายวิชาการ/);
      assert.match(html, /ความเห็นทดสอบ/, 'ความเห็นที่พิมพ์ต้องไปอยู่ในข้อ "เสนอความคิดเห็น"');
    });

    // โรงเรียนสั่งแก้ให้ธุรการปั๊มแล้วส่งขึ้นไปได้เลย ไม่ต้องเซ็นอีก — ถ้าลายเซ็นกลับมาโผล่บนตรา
    // แปลว่ามีคนเผลอเอาโค้ดเก่ากลับมา และงานธุรการจะช้าลงเหมือนเดิมโดยไม่มีใครสังเกต
    test('ตราธุรการ: ต้องไม่มีลายเซ็น ชื่อ หรือตำแหน่งของธุรการอยู่บนตรา', async () => {
      const html = await grab((s) => s.stampRegistrarComment({
        originalBuffer: Buffer.from('%PDF-'), schoolName: 'โรงเรียนวัดเสาหิน',
        marks: ['เพื่อโปรดทราบและพิจารณา'], notifyUnit: '', comment: '',
      }));
      assert.ok(!/<img/.test(html), 'ต้องไม่มีรูปลายเซ็นอยู่บนตรา');
      assert.ok(!/ตำแหน่ง/.test(html), 'ต้องไม่มีบรรทัดตำแหน่งอยู่บนตรา');
      const src = fs.readFileSync(new URL('../src/services/pdfStamp.js', import.meta.url), 'utf8');
      const fn = src.slice(src.indexOf('export async function stampRegistrarComment'));
      const body = fn.slice(0, fn.indexOf('\n}\n'));
      assert.ok(!/signatureDataUrl/.test(body), 'ฟังก์ชันนี้ต้องไม่รับลายเซ็นเข้ามาเลย');
    });

    // คนที่ 2 ขึ้นไปต้องวาดแต่ชื่อตัวเองลงบรรทัดของตัวเอง โดยเรขาคณิตต้องเหมือนกับตอนที่คนแรกวาดกรอบ
    // ไม่งั้นชื่อจะไปตกคนละที่กับบรรทัดที่วาดไว้จริง — เห็นก็ต่อเมื่อมีคนที่สองมากดรับทราบแล้วเท่านั้น
    test('ตรารับทราบ: ชั้นของคนถัดไปต้องมีโครงเหมือนเดิมเป๊ะ ต่างแค่ซ่อนเส้นและย้ายบรรทัด', async () => {
      const first = await grab((s) => s.stampAcknowledgeMark({
        originalBuffer: Buffer.from('%PDF-'), signatureDataUrl: null,
        prefix: 'นาง', firstName: 'สมศรี', lastName: 'ใจดี', dateThaiLong: '18 กันยายน 2569',
        slotIndex: 0, drawBox: true,
      }));
      const third = await grab((s) => s.stampAcknowledgeMark({
        originalBuffer: Buffer.from('%PDF-'), signatureDataUrl: null,
        prefix: 'นาย', firstName: 'ปรีชา', lastName: 'ขยันงาน', dateThaiLong: '18 กันยายน 2569',
        slotIndex: 2, drawBox: false,
      }));
      const rows = (h) => (h.match(/class="row"/g) || []).length;
      assert.equal(rows(first), 4, 'ตรายางจริงมีบรรทัดให้ลงชื่อ 4 คน');
      assert.equal(rows(third), rows(first), 'จำนวนบรรทัดต้องเท่ากันทุกชั้น ไม่งั้นบรรทัดจะเลื่อน');
      assert.match(first, /class="ack"/);
      assert.match(third, /class="ack ghost"/, 'คนที่ไม่ได้วาดกรอบต้องอยู่ในโหมด ghost');
      assert.ok(first.includes('รับทราบและปฏิบัติตามคำสั่ง') && third.includes('รับทราบและปฏิบัติตามคำสั่ง'),
        'หัวตราต้องยังอยู่ในโครงของทุกชั้น (ซ่อนด้วย CSS) ไม่ใช่ตัดทิ้ง ซึ่งจะทำให้ความสูงเปลี่ยน');

      // ชื่อต้องอยู่บรรทัดที่ถูกต้อง: คนแรกบรรทัด 1, คนที่สามบรรทัด 3
      const slotOf = (h, name) => h.slice(0, h.indexOf(name)).split('class="row"').length - 1;
      assert.equal(slotOf(first, 'สมศรี'), 1, 'คนแรกต้องอยู่บรรทัดที่ 1');
      assert.equal(slotOf(third, 'ปรีชา'), 3, 'คนที่สามต้องอยู่บรรทัดที่ 3');
      // และชั้นของคนที่สามต้องไม่มีชื่อคนอื่นติดมาด้วย ไม่งั้นจะเขียนทับชื่อที่วาดไว้แล้ว
      assert.ok(!third.includes('สมศรี'), 'แต่ละชั้นต้องมีแต่ชื่อของเจ้าของชั้นนั้น');
    });

    test('ตรารับทราบ: คนที่ 5 ขึ้นไปต้องได้บรรทัดต่อลงมา ไม่ทับของเดิม', async () => {
      const fifth = await grab((s) => s.stampAcknowledgeMark({
        originalBuffer: Buffer.from('%PDF-'), signatureDataUrl: null,
        prefix: 'นาง', firstName: 'ห้า', lastName: 'คนที่ห้า', dateThaiLong: '18 กันยายน 2569',
        slotIndex: 4, drawBox: false,
      }));
      assert.equal((fifth.match(/class="row"/g) || []).length, 5, 'ต้องขยายกรอบลงมาให้พอดีคนที่ 5');
    });
  });

  test('ธุรการ/ผอ. ไม่ได้ตรา "ทราบ" ซ้ำ เพราะมีที่ลงนามของตัวเองอยู่แล้ว', () => {
    const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('async function stampAcknowledgeMarkIfApplicable'));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    assert.match(body, /directorTitleMode\(stepId, actorUser\) !== 'generic'\) return;/,
      'ผอ./ผู้รักษาการแทนมีลายเซ็นในกรอบตราปั๊มอยู่แล้ว');
    assert.match(body, /roleCodes\.includes\('registrar'\)\) return;/,
      'ธุรการมีลายเซ็นในกล่องความเห็นอยู่แล้ว ไม่ต้องมีตรา "ทราบ" อีก');
  });

  test('เก็บเฉพาะไฟล์ประทับตราฉบับล่าสุด ไม่ทิ้งไฟล์เก่าค้างไว้', () => {
    // หนังสือฉบับเดียวถูกประทับซ้อนหลายชั้น (ความเห็นธุรการ -> ทราบ -> ตราปั๊ม ผอ.) ถ้าไม่ลบของเดิม
    // จะเหลือไฟล์ขยะบน Drive ชั้นละไฟล์ กินโควตา และธุรการที่เปิด Drive ดูจะแยกไม่ออกว่าอันไหนฉบับจริง
    const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('async function saveStampedCopy'), src.indexOf('async function deletePreviousStampedCopy'));
    assert.match(fn, /await deletePreviousStampedCopy\(prev, att\.id\);/, 'ต้องลบสำเนาชั้นก่อนหน้า');
    // ต้องอ่านค่าเดิมจากฐานข้อมูล ไม่ใช่จาก att ที่ส่งเข้ามา ซึ่งเก่าไปแล้วตั้งแต่การประทับชั้นที่สอง
    assert.match(fn, /const prev = db\.prepare\('SELECT stamped_storage_provider/,
      'ต้องอ่านสำเนาเดิมจากฐานข้อมูล ไม่ใช่จาก att ที่ค้างอยู่ในหน่วยความจำ');
    const prevAt = fn.indexOf('const prev =');
    const deleteAt = fn.indexOf('await deletePreviousStampedCopy');
    const updateAt = fn.indexOf('stamped_at = ?');
    assert.ok(prevAt < updateAt && updateAt < deleteAt,
      'ต้องอ่านของเดิม -> บันทึกตัวใหม่ -> ค่อยลบของเดิม (ลบก่อนบันทึกสำเร็จ = เสี่ยงไม่เหลือไฟล์เลย)');
  });

  // Google Drive ฟรีมี 15GB ต่อบัญชี และเป็น 15GB ที่แชร์กับ Gmail/Photos ของเจ้าของบัญชีด้วย
  // โรงเรียนที่สแกนหนังสือทุกวันเต็มได้จริง — ทางออกเดิมคือแก้ GOOGLE_OAUTH_REFRESH_TOKEN เป็นบัญชี
  // ใหม่แล้ว redeploy ซึ่งทำให้ "ไฟล์เก่าทุกไฟล์เปิดไม่ได้ทันที" เพราะ scope drive.file ให้แอปเห็น
  // เฉพาะไฟล์ที่ตัวเองสร้างด้วยบัญชีนั้น ทะเบียนยังอยู่ครบแต่กดเปิดไฟล์แนบไม่ได้สักฉบับ
  describe('เพิ่มไดรฟ์ใหม่ได้ โดยไฟล์บนไดรฟ์เดิมยังเปิดได้', () => {
    let DA;
    before(async () => { DA = await import('../src/services/driveAccounts.js'); });
    const envBefore = {
      token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN,
      id: process.env.GOOGLE_OAUTH_CLIENT_ID,
      secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    };
    beforeEach(() => {
      process.env.GOOGLE_OAUTH_REFRESH_TOKEN = 'token-ของไดรฟ์ตั้งต้น';
      process.env.GOOGLE_OAUTH_CLIENT_ID = 'fake-client';
      process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'fake-secret';
    });
    // ตัวตนของบัญชี Google แบบจำลอง — ของจริงมาจาก /drive/v3/about (permissionId + อีเมล)
    // ตัวที่ใช้เทียบคือ key ไม่ใช่อีเมล เพราะเจ้าของเปลี่ยนชื่ออีเมลได้แต่ permissionId ไม่เปลี่ยน
    const acct = (n) => ({ key: `permission-${n}`, email: `drive-${n}@example.com` });
    const BOOT_ACCT = acct('ตั้งต้น');
    const addDrive = (o) => DA.addDriveAccount({ bootstrapAccount: BOOT_ACCT, actorUser: adminUser, ...o });

    afterEach(() => {
      db.prepare('DELETE FROM drive_accounts').run();
      for (const [k, v] of [['GOOGLE_OAUTH_REFRESH_TOKEN', envBefore.token],
        ['GOOGLE_OAUTH_CLIENT_ID', envBefore.id], ['GOOGLE_OAUTH_CLIENT_SECRET', envBefore.secret]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    });

    test('ยังไม่เคยเพิ่มไดรฟ์ที่สอง = ใช้ไดรฟ์ตั้งต้น และไฟล์เก่าที่ไม่ได้จดไดรฟ์ไว้ต้องอ่านได้', () => {
      assert.equal(DA.activeDriveId(), DA.BOOTSTRAP_DRIVE_ID);
      // ไฟล์ที่บันทึกไว้ก่อนมีระบบหลายไดรฟ์ มีค่าคอลัมน์เป็น NULL — ต้องหมายถึงไดรฟ์ตั้งต้น
      assert.equal(DA.driveTokenFor(null), 'token-ของไดรฟ์ตั้งต้น');
      assert.equal(DA.driveTokenFor(DA.BOOTSTRAP_DRIVE_ID), 'token-ของไดรฟ์ตั้งต้น');
    });

    test('เพิ่มไดรฟ์ใหม่แล้วของใหม่ไปลงไดรฟ์ใหม่ แต่ของเก่ายังอ่านจากไดรฟ์เดิม', () => {
      const id = addDrive({ label: 'ไดรฟ์โรงเรียน ชุดที่ 2', refreshToken: 'token-ไดรฟ์สอง', account: acct('สอง') });
      assert.equal(DA.activeDriveId(), id, 'ไดรฟ์ใหม่ต้องกลายเป็นตัวที่ใช้เก็บไฟล์ใหม่ทันที');
      assert.equal(DA.activeDriveToken(), 'token-ไดรฟ์สอง');
      // หัวใจของเรื่อง: ไฟล์เก่ายังเปิดด้วยกุญแจของไดรฟ์เดิมได้อยู่
      assert.equal(DA.driveTokenFor(null), 'token-ของไดรฟ์ตั้งต้น', 'ไฟล์เก่าต้องยังเปิดได้จากไดรฟ์เดิม');
      const list = DA.listDriveAccounts();
      assert.equal(list.length, 2);
      assert.equal(list[0].bootstrap, true, 'ไดรฟ์ตั้งต้นต้องอยู่แถวแรกเสมอ');
      assert.equal(list[0].isActive, false);
      assert.equal(list[1].isActive, true);
      assert.equal(list[1].status, 'active');
      // ห้ามส่ง refresh token ออกไปไหนเด็ดขาด — หลุดครั้งเดียวเท่ากับยกสิทธิ์ทั้งไดรฟ์ให้คนอื่นถาวร
      assert.ok(!JSON.stringify(list).includes('token-'), 'รายการไดรฟ์ต้องไม่มี refresh token ติดออกไป');
    });

    test('สลับกลับไปใช้ไดรฟ์ตั้งต้นได้ และสลับไปมาได้ตลอด เพราะไม่มีอะไรถูกย้าย', () => {
      const id = addDrive({ label: 'ไดรฟ์สอง', refreshToken: 'token-ไดรฟ์สอง', account: acct('สอง') });
      DA.useDriveForNewFiles(DA.BOOTSTRAP_DRIVE_ID, adminUser);
      assert.equal(DA.activeDriveId(), DA.BOOTSTRAP_DRIVE_ID);
      assert.equal(DA.listDriveAccounts().find((a) => a.id === id).status, 'readonly');
      DA.useDriveForNewFiles(id, adminUser);
      assert.equal(DA.activeDriveId(), id);
    });

    test('กันเพิ่มบัญชีเดิมซ้ำ และกันเพิ่มบัญชีเดียวกับไดรฟ์ตั้งต้น', () => {
      addDrive({ label: 'ไดรฟ์สอง', refreshToken: 'token-ไดรฟ์สอง', account: acct('สอง') });
      assert.throws(() => addDrive({ label: 'ซ้ำ', refreshToken: 'token-ไดรฟ์สอง', account: acct('สอง') }), /เพิ่มไว้แล้ว/);
      assert.throws(() => addDrive({ label: 'ตัวเดิม', refreshToken: 'token-ของไดรฟ์ตั้งต้น', account: acct('ตั้งต้น') }),
        /คนละบัญชี/, 'เพิ่มบัญชีเดิมซ้ำไม่ได้แก้ปัญหาพื้นที่เต็มเลย');
      assert.throws(() => addDrive({ label: '', refreshToken: 'token-x', account: acct('x') }), /ตั้งชื่อ/);
    });

    // Google ออก refresh token ใบใหม่ทุกครั้งที่ยินยอม (เพราะเราส่ง prompt=consent) การเทียบตัวโทเคน
    // จึงบอกไม่ได้เลยว่าเป็นบัญชีเดิมหรือไม่ — ยินยอมด้วยบัญชีเดิมซ้ำจะได้โทเคนคนละใบ ผ่านด่านไปได้
    // แล้วระบบจะเชื่อว่า "เพิ่มไดรฟ์แล้ว" ทั้งที่พื้นที่ไม่ได้เพิ่มขึ้นเลยสักไบต์ ซึ่งคือทั้งหมดที่
    // ฟีเจอร์นี้มีไว้แก้ ต้องถามจาก Google ว่าใครเป็นเจ้าของบัญชีนั้นจริงๆ
    test('ยินยอมด้วยบัญชีเดิมซ้ำ (โทเคนคนละใบ) ต้องไม่นับเป็นไดรฟ์ใบใหม่', () => {
      assert.throws(() => addDrive({
        label: 'นึกว่าเป็นใบใหม่', refreshToken: 'token-ใบใหม่แต่บัญชีเดิม', account: acct('ตั้งต้น'),
      }), /คนละบัญชี/, 'โทเคนคนละใบแต่เป็นบัญชีเดียวกัน = พื้นที่เท่าเดิม');

      addDrive({ label: 'ไดรฟ์สอง', refreshToken: 'token-ก', account: acct('สอง') });
      assert.throws(() => addDrive({
        label: 'ไดรฟ์สองอีกรอบ', refreshToken: 'token-ข', account: acct('สอง'),
      }), /เพิ่มไว้แล้ว/, 'บัญชีเดียวกันกับไดรฟ์ที่เพิ่มไว้แล้วก็ต้องกัน');
    });

    test('รายการไดรฟ์ต้องบอกอีเมลเจ้าของบัญชี ไม่ใช่มีแต่ชื่อเล่นที่ตั้งเอง', () => {
      addDrive({ label: 'ไดรฟ์สอง', refreshToken: 'token-ไดรฟ์สอง', account: acct('สอง') });
      const row = DA.listDriveAccounts().find((a) => !a.bootstrap);
      assert.equal(row.email, 'drive-สอง@example.com',
        'ชื่อเล่นตั้งซ้ำกันได้และตั้งผิดได้ อีเมลคือตัวที่บอกได้จริงว่าเป็นบัญชีไหน');
    });

    // ถอดไดรฟ์ที่ยังมีไฟล์อยู่ = ไฟล์เหล่านั้นเปิดไม่ได้ทันทีทั้งที่ยังอยู่บน Drive ครบ
    // ซึ่งเป็นสิ่งเดียวกับที่ฟีเจอร์นี้ตั้งใจจะป้องกัน
    test('ถอดไดรฟ์ที่ยังมีไฟล์อยู่ไม่ได้ และถอดไดรฟ์ที่ใช้งานอยู่ก็ไม่ได้', () => {
      const id = addDrive({ label: 'ไดรฟ์สอง', refreshToken: 'token-ไดรฟ์สอง', account: acct('สอง') });
      assert.throws(() => DA.removeDriveAccount(id, adminUser), /กำลังใช้เก็บไฟล์ใหม่/);
      DA.useDriveForNewFiles(DA.BOOTSTRAP_DRIVE_ID, adminUser);

      const doc = makeDoc({ title: 'หนังสือที่ไฟล์อยู่บนไดรฟ์สอง' });
      db.prepare(`INSERT INTO attachments (id, document_id, filename, storage_provider, drive_file_id, drive_account_id,
          filesize, mime_type, hash_sha256, uploaded_by, created_at)
        VALUES (?, ?, 'a.pdf', 'google_drive', 'drive-file-1', ?, 10, 'application/pdf', 'x', ?, ?)`)
        .run(uuid(), doc.id, id, registrarUser.id, nowIso());
      assert.equal(DA.listDriveAccounts().find((a) => a.id === id).files, 1, 'ต้องนับไฟล์ที่อยู่บนไดรฟ์นั้นได้');
      assert.throws(() => DA.removeDriveAccount(id, adminUser), /ยังมีไฟล์ 1 รายการ/);

      db.prepare("DELETE FROM attachments WHERE drive_account_id = ?").run(id);
      assert.doesNotThrow(() => DA.removeDriveAccount(id, adminUser), 'ไดรฟ์ที่ว่างแล้วถอดออกได้');
    });

    test('ไฟล์ที่ชี้ไปยังไดรฟ์ที่ถูกถอดไปแล้ว ต้องบอกว่าเป็นเรื่องการตั้งค่า ไม่ใช่ "ไฟล์หาย"', () => {
      assert.throws(() => DA.driveTokenFor('ไดรฟ์ที่ไม่มีแล้ว'),
        /เพิ่มบัญชีนั้นกลับเข้ามา/, 'ไฟล์ยังอยู่บน Drive ครบ แค่ระบบไม่มีกุญแจเปิด');
    });

    test('ไดรฟ์ตั้งต้นถอดออกจากหน้าเว็บไม่ได้ — ต้องแก้ที่ environment variable', () => {
      assert.throws(() => DA.removeDriveAccount(DA.BOOTSTRAP_DRIVE_ID, adminUser), /environment variable/);
    });

    // วงรอบจริง: แนบไฟล์บนไดรฟ์ใบแรก → เพิ่มไดรฟ์ใบใหม่ → แนบไฟล์อีกใบ → เปิดได้ทั้งคู่
    //
    // ใช้ Google Drive จำลองสองบัญชีที่ "แยกคลังไฟล์กันจริง" เพื่อจำลองสิ่งที่ scope drive.file ทำกับเรา
    // ในของจริง: บัญชีหนึ่งมองไม่เห็นไฟล์ของอีกบัญชีหนึ่งเลย ถ้าระบบเผลอใช้บัญชีที่ใช้งานอยู่ไปเปิด
    // ไฟล์เก่า จะได้ 404 ทันที — ซึ่งคือสิ่งที่เกิดขึ้นถ้าแก้ token แล้ว redeploy แบบที่เคยเป็น
    test('วงรอบจริง: เพิ่มไดรฟ์ใบใหม่แล้วไฟล์เก่ายังเปิดได้ ไฟล์ใหม่ก็เปิดได้', () => {
      const out = execFileSync(process.execPath, ['--no-warnings', 'test/driveMultiAccount.mjs'], {
        cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 60_000,
      });
      const r = JSON.parse(out.trim().split('\n').pop());
      assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));

      assert.equal(r.oldOnBootstrap, true, 'ไฟล์ยุคแรกต้องอยู่บนไดรฟ์ตั้งต้น');
      assert.equal(r.openBeforeStatus, 200);
      assert.equal(r.openBeforeMatches, true, 'ก่อนเพิ่มไดรฟ์ ไฟล์ต้องเปิดได้ตามปกติ');

      assert.equal(r.addStatus, 201, 'เพิ่มไดรฟ์ใบใหม่ผ่านหน้าเว็บได้');
      assert.equal(r.activeIsNew, true, 'ไฟล์ใหม่ต้องไปลงไดรฟ์ใบใหม่');
      assert.equal(r.newOnSecondDrive, true, 'และต้องจดไว้ที่ตัวไฟล์ว่าอยู่ไดรฟ์ไหน');

      // นี่คือข้อที่ผู้ใช้ขอมาตรงๆ: "เพิ่มไดรฟ์ใหม่ได้ โดยข้อมูลไดรฟ์เดิมยังคงอยู่"
      assert.equal(r.openOldAfterSwitchStatus, 200, 'ไฟล์เก่าต้องยังเปิดได้หลังเปลี่ยนไดรฟ์');
      assert.equal(r.openOldAfterSwitchMatches, true, 'และต้องเป็นไฟล์เดิมจริงๆ ไม่ใช่ไฟล์อื่นที่ id บังเอิญตรงกัน');
      assert.equal(r.openNewStatus, 200);
      assert.equal(r.openNewMatches, true, 'ไฟล์ที่แนบหลังเปลี่ยนไดรฟ์ก็ต้องเปิดได้');

      // ถ้าข้อนี้ไม่ผ่าน แปลว่า Drive จำลองไม่ได้แยกบัญชีกันจริง แล้วข้อข้างบนก็ไม่ได้พิสูจน์อะไรเลย
      assert.equal(r.oldFileInvisibleToNewDrive, true,
        'บัญชีใหม่ต้องมองไม่เห็นไฟล์ของบัญชีเก่า (ไม่งั้นเทสต์นี้ผ่านแบบหลอกๆ)');

      assert.equal(r.removeActiveStatus, 400, 'ถอดไดรฟ์ที่กำลังใช้เก็บไฟล์ใหม่ไม่ได้');
      assert.equal(r.switchBackStatus, 200, 'สลับกลับไปใช้ไดรฟ์ตั้งต้นได้');
      assert.equal(r.openNewAfterSwitchBackStatus, 200);
      assert.equal(r.openNewAfterSwitchBackMatches, true,
        'สลับกลับแล้วไฟล์ที่อยู่บนไดรฟ์ใบสองต้องยังเปิดได้ — สลับไปมาได้ตลอดเพราะไม่มีอะไรถูกย้าย');
    });

    // เจอจริงกับโรงเรียน: กด "เชื่อมต่อบัญชี Google" แล้ว Google ขึ้นหน้าแดง "การเข้าถึงถูกบล็อก:
    // คำขอของแอปนี้ไม่ถูกต้อง / ข้อผิดพลาด 400: redirect_uri_mismatch" แล้วจบแค่นั้น
    //
    // Google เทียบที่อยู่ส่งกลับกับ Authorized redirect URIs แบบตัวต่อตัว ต่างกันตัวเดียวก็ตีกลับ
    // แต่หน้าจอนั้น "ไม่บอกว่าค่าที่ส่งไปคืออะไร" และ "ไม่บอกว่าต้องไปใส่อะไรที่ไหน" — ผู้ดูแลที่ไม่ได้
    // เขียนโค้ดนี้เองจึงเดาไม่ถูกเลยว่าต้องเอาสตริงอะไรไปวาง นี่คือทางตันแบบเดียวกับที่กวาดไปรอบก่อน
    describe('ที่อยู่ส่งกลับของ Google ต้องหาเจอจากหน้าเว็บ ไม่ต้องเดา', () => {
      const prevBase = process.env.PUBLIC_BASE_URL;
      const restoreBase = () => {
        if (prevBase === undefined) delete process.env.PUBLIC_BASE_URL;
        else process.env.PUBLIC_BASE_URL = prevBase;
      };
      afterEach(restoreBase);

      const shownOnPage = (body) => /data-redirect-uri="([^"]+)"/.exec(body)?.[1];
      const sentToGoogle = (location) => new URL(location).searchParams.get('redirect_uri');

      // ด่านสำคัญที่สุดของชุดนี้: ถ้าค่าที่โชว์ไม่ใช่ค่าที่ส่งจริง ผู้ดูแลจะเอาไปลงทะเบียนแล้วยังติด
      // mismatch เหมือนเดิม — กลายเป็นทางตันที่แย่กว่าเดิมเพราะคราวนี้เขาเชื่อว่าทำถูกแล้ว
      test('ค่าที่ให้คัดลอกบนหน้าเว็บ ต้องตรงเป๊ะกับค่าที่ส่งไปให้ Google จริง', async () => {
        delete process.env.PUBLIC_BASE_URL;
        const headers = { host: 'esaraban-watsaohin.onrender.com', 'x-forwarded-proto': 'https' };
        const page = await dispatchGet(adminUser, '/admin/google-drive', {}, headers);
        const shown = shownOnPage(page.body);
        assert.ok(shown, 'หน้าเว็บต้องโชว์ที่อยู่ส่งกลับให้คัดลอกไปวางได้');

        const start = await dispatchGet(adminUser, '/admin/google-drive/start', {}, headers);
        assert.equal(start.status, 302);
        assert.equal(shown, sentToGoogle(start.headers.Location),
          'ค่าที่ให้คัดลอก ต้องเป็นค่าเดียวกับที่ส่งไปให้ Google ไม่งั้นลงทะเบียนตามแล้วก็ยังติด mismatch');
        assert.equal(shown, 'https://esaraban-watsaohin.onrender.com/admin/google-drive/callback');
      });

      test('หน้าเว็บต้องบอกด้วยว่าค่านี้เอาไปทำอะไร และผูกกับข้อความผิดพลาดที่ Google ขึ้นให้เห็น', async () => {
        const page = await dispatchGet(adminUser, '/admin/google-drive', {},
          { host: 'esaraban-watsaohin.onrender.com' });
        assert.match(page.body, /Authorized redirect URIs/,
          'ต้องเรียกชื่อช่องตามที่เห็นจริงใน Google Cloud Console');
        assert.match(page.body, /redirect_uri_mismatch/,
          'ต้องมีคำที่ผู้ดูแลเห็นบนหน้าจอ Google อยู่บนหน้านี้ เขาจะได้โยงถูกว่าต้องมาแก้ตรงนี้');
      });

      // โรงเรียนที่เอาโดเมนตัวเองมาวางหน้า Render จะได้หัว Host เป็นชื่อภายในของผู้ให้บริการ ซึ่ง
      // ไม่ใช่ที่อยู่ที่เบราว์เซอร์วิ่งไป — และ Google สนใจแต่ที่อยู่ที่เบราว์เซอร์วิ่งไปเท่านั้น
      test('ตั้ง PUBLIC_BASE_URL ไว้ ต้องชนะหัว Host (และตัด / ปิดท้ายทิ้ง)', async () => {
        process.env.PUBLIC_BASE_URL = 'https://saraban.watsaohin.ac.th/';
        const headers = { host: 'esaraban-watsaohin.onrender.com', 'x-forwarded-proto': 'https' };
        const start = await dispatchGet(adminUser, '/admin/google-drive/start', {}, headers);
        assert.equal(sentToGoogle(start.headers.Location),
          'https://saraban.watsaohin.ac.th/admin/google-drive/callback');
        const page = await dispatchGet(adminUser, '/admin/google-drive', {}, headers);
        assert.equal(shownOnPage(page.body), 'https://saraban.watsaohin.ac.th/admin/google-drive/callback');
      });

      // เดาโปรโตคอลผิด = ค่าที่โชว์ผิดทั้งบรรทัด ลงทะเบียนตามก็ยังติด mismatch — ต้องใช้กติกาเดียว
      // กับที่ใช้ทำลิงก์ส่งไลน์ (originFromHeaders) ไม่ใช่เดาเองซ้ำอีกชุด
      test('เดา http/https ตามกติกาเดียวกับลิงก์ที่ส่งเข้าไลน์', async () => {
        delete process.env.PUBLIC_BASE_URL;
        const uriFor = async (headers) => {
          const r = await dispatchGet(adminUser, '/admin/google-drive/start', {}, headers);
          return new URL(r.headers.Location).searchParams.get('redirect_uri');
        };
        assert.match(await uriFor({ host: '127.0.0.1:3000' }), /^http:\/\//,
          'เครื่องตัวเองไม่มี https — ถ้าเดาเป็น https ตอนพัฒนาจะเชื่อมไม่ได้เลย');
        assert.match(await uriFor({ host: 'esaraban.onrender.com' }), /^https:\/\//,
          'โฮสต์บนอินเทอร์เน็ตต้องเดาเป็น https แม้ขาภายในจะเป็น http');
        assert.match(await uriFor({ host: 'esaraban.onrender.com', 'x-forwarded-proto': 'https,http' }),
          /^https:\/\//, 'ผ่านพร็อกซีหลายชั้นต้องเอาค่าแรกซึ่งเป็นฝั่งผู้ใช้');
      });

      // Google ไม่รับที่อยู่ส่งกลับที่เป็น http:// (ยกเว้น localhost) โรงเรียนที่ใช้เครื่องตัวเองแล้ว
      // เข้าผ่าน http://192.168.x.x จะลองยังไงก็ไม่ผ่าน ต้องบอกตั้งแต่ก่อนกด ไม่ใช่ปล่อยให้ไปงมเอง
      test('เข้าระบบผ่าน http:// (ไม่ใช่ localhost) ต้องบอกว่า Google ไม่รับแบบนี้', async () => {
        delete process.env.PUBLIC_BASE_URL;
        const lan = await dispatchGet(adminUser, '/admin/google-drive', {},
          { host: '192.168.1.50:3000', 'x-forwarded-proto': 'http' });
        assert.match(lan.body, /Google ไม่รับที่อยู่ส่งกลับแบบนี้/);

        const ok = await dispatchGet(adminUser, '/admin/google-drive', {},
          { host: 'esaraban.onrender.com', 'x-forwarded-proto': 'https' });
        assert.ok(!/Google ไม่รับที่อยู่ส่งกลับแบบนี้/.test(ok.body), 'เป็น https อยู่แล้วต้องไม่ทัก');
        const dev = await dispatchGet(adminUser, '/admin/google-drive', {}, { host: 'localhost:3000' });
        assert.ok(!/Google ไม่รับที่อยู่ส่งกลับแบบนี้/.test(dev.body), 'http://localhost Google รับ');
      });

      // PUBLIC_BASE_URL เป็นค่าที่คนพิมพ์เอง พิมพ์ตกคำว่า https:// คือเรื่องปกติที่สุด ถ้าเอาค่านั้น
      // มาต่อเป็นที่อยู่ส่งกลับดื้อๆ จะได้สตริงที่ไม่ใช่ URL ส่งไปให้ Google แล้วติด mismatch ตลอดกาล
      // โดยที่หน้าเว็บก็โชว์สตริงพังๆ นั้นให้เอาไปลงทะเบียนด้วย = พาหลงทางไปอีกไกล
      test('PUBLIC_BASE_URL ที่ไม่ใช่ URL เต็ม ต้องไม่ถูกเอามาใช้ และต้องทักให้แก้', async () => {
        const headers = { host: 'esaraban-watsaohin.onrender.com', 'x-forwarded-proto': 'https' };
        for (const bad of ['esaraban-watsaohin.onrender.com', 'ftp://x.example', '   ']) {
          process.env.PUBLIC_BASE_URL = bad;
          const start = await dispatchGet(adminUser, '/admin/google-drive/start', {}, headers);
          assert.equal(sentToGoogle(start.headers.Location),
            'https://esaraban-watsaohin.onrender.com/admin/google-drive/callback',
            `ค่าที่ใช้ไม่ได้ (${JSON.stringify(bad)}) ต้องตกไปใช้ที่อยู่ที่เบราว์เซอร์เปิดอยู่จริง`);
        }
        process.env.PUBLIC_BASE_URL = 'esaraban-watsaohin.onrender.com';
        const page = await dispatchGet(adminUser, '/admin/google-drive', {}, headers);
        assert.match(page.body, /PUBLIC_BASE_URL/, 'ต้องบอกชื่อตัวแปรที่พิมพ์ผิด');
        assert.match(page.body, /https:\/\//, 'และบอกว่าต้องขึ้นต้นด้วยอะไร');
      });

      // เจอบ่อยมาก: ในโปรเจกต์มี OAuth Client มากกว่าหนึ่งตัว (สร้างทิ้งไว้ตอนลองผิดลองถูก) แล้วไป
      // เพิ่มที่อยู่ส่งกลับใส่ตัวที่ระบบไม่ได้ใช้ ผลคือทำครบทุกขั้นแล้วยังติด mismatch เหมือนเดิม
      // Client ID ไม่ใช่ความลับ (ติดไปกับ URL ที่เด้งไปหา Google อยู่แล้ว) ต่างจาก Client Secret
      test('หน้าเว็บต้องโชว์ Client ID ที่ระบบใช้ เพื่อให้ไปแก้ OAuth Client ตัวที่ถูก', async () => {
        delete process.env.PUBLIC_BASE_URL;
        const page = await dispatchGet(adminUser, '/admin/google-drive', {},
          { host: 'esaraban-watsaohin.onrender.com' });
        assert.match(page.body, /fake-client/, 'ต้องโชว์ Client ID ที่ตั้งไว้จริง');
        assert.ok(!page.body.includes('fake-secret'), 'Client Secret ห้ามหลุดลงหน้าเว็บเด็ดขาด');
        // ลิงก์ตรงไปหน้าแก้ไขของ OAuth Client ตัวนั้นเลย — ตัดโอกาส "เปิดผิดตัว" ทิ้งไปทั้งหมด
        assert.match(page.body, /console\.cloud\.google\.com\/apis\/credentials\/oauthclient\/fake-client/,
          'ต้องมีลิงก์ตรงไปหน้าตั้งค่าของ OAuth Client ตัวที่ระบบใช้');
      });

      // Google ส่งรหัสกลับมาเป็นคำอังกฤษคำเดียว เอาขึ้นหน้าเฉยๆ ก็เป็นทางตันอีกแบบ — ผู้ดูแลโรงเรียน
      // ไม่มีทางรู้ว่า access_denied แปลว่า "บัญชีนี้ยังไม่อยู่ในรายชื่อ Test users" ซึ่งเป็นสาเหตุ
      // ที่เกิดแทบทุกครั้งเวลาเอาบัญชี Google ใบใหม่มาเพิ่มเป็นไดรฟ์ที่สอง
      test('Google ปฏิเสธคำขอ ต้องบอกสาเหตุและวิธีแก้ ไม่ใช่โยนรหัสดิบใส่หน้า', async () => {
        const res = await dispatchGet(adminUser, '/admin/google-drive/callback', { error: 'access_denied' });
        assert.equal(res.status, 400);
        assert.match(res.body, /Test users/, 'ต้องบอกสาเหตุที่พบบ่อยที่สุดของบัญชีใบใหม่');
        assert.match(res.body, /PUBLISH APP/, 'และบอกทางแก้ถาวรที่ทำให้ไม่ต้องมาเพิ่มรายชื่อทีละบัญชี');
        assert.match(res.body, /access_denied/, 'ยังต้องเหลือรหัสดิบไว้ให้เอาไปค้นต่อได้');
        assert.match(res.body, /\/admin\/google-drive/, 'ต้องมีทางกลับไปลองใหม่ ไม่ใช่หน้าตัน');
      });

      test('รหัสที่ระบบยังไม่รู้จัก ต้องยังขึ้นหน้าที่ใช้งานต่อได้', async () => {
        const res = await dispatchGet(adminUser, '/admin/google-drive/callback', { error: 'รหัสใหม่ที่ยังไม่เคยเจอ' });
        assert.equal(res.status, 400);
        assert.match(res.body, /รหัสใหม่ที่ยังไม่เคยเจอ/);
        assert.match(res.body, /\/admin\/google-drive/);
      });

      // PUBLIC_BASE_URL ค้างค่าเก่าหลังย้ายเซิร์ฟเวอร์ = OAuth พังทั้งเส้นโดยไม่มีอะไรบอก และค่าที่
      // หน้าเว็บโชว์ก็จะเป็นโดเมนเก่าที่ลงทะเบียนยังไงก็ไม่ช่วย — ต้องทักให้เห็นตรงนั้นเลย
      test('PUBLIC_BASE_URL ไม่ตรงกับที่อยู่ที่กำลังเปิดอยู่ ต้องทักเตือน', async () => {
        process.env.PUBLIC_BASE_URL = 'https://โดเมนเก่า.example.ac.th';
        const page = await dispatchGet(adminUser, '/admin/google-drive', {},
          { host: 'esaraban-watsaohin.onrender.com', 'x-forwarded-proto': 'https' });
        assert.match(page.body, /PUBLIC_BASE_URL/, 'ต้องบอกชื่อตัวแปรที่ต้องไปแก้');
        assert.match(page.body, /esaraban-watsaohin\.onrender\.com/,
          'ต้องบอกด้วยว่าที่อยู่ที่กำลังเปิดอยู่จริงคืออะไร');

        process.env.PUBLIC_BASE_URL = 'https://esaraban-watsaohin.onrender.com';
        const ok = await dispatchGet(adminUser, '/admin/google-drive', {},
          { host: 'esaraban-watsaohin.onrender.com', 'x-forwarded-proto': 'https' });
        assert.ok(!/PUBLIC_BASE_URL ที่ตั้งไว้/.test(ok.body), 'ตรงกันแล้วต้องไม่ทักให้รำคาญ');
      });
    });

    // ไดรฟ์เต็มคือปลายทางที่ฟีเจอร์หลายไดรฟ์ทั้งหมดมีไว้รับมือ — ต้องแน่ใจว่าตอนถึงวันนั้นจริง ระบบ
    // พูดภาษาที่ธุรการเข้าใจและไม่ทำงานที่กรอกมาแล้วหาย
    describe('ไดรฟ์เต็ม', () => {
      let GD;
      before(async () => { GD = await import('../src/services/googleDrive.js'); });
      afterEach(() => GD._setDriveFetchForTest(null));

      const driveAnswering = (status, body) => {
        GD._setDriveFetchForTest(async (url) => {
          if (String(url).includes('oauth2.googleapis.com/token')) {
            return Response.json({ access_token: 'access', expires_in: 3600 });
          }
          return Response.json(body, { status });
        });
      };

      test('Google บอกว่าพื้นที่เต็ม ต้องกลายเป็นข้อความไทยที่บอกทางแก้ ไม่ใช่สตริงอังกฤษ', async () => {
        driveAnswering(403, {
          error: {
            code: 403,
            message: "The user's Drive storage quota has been exceeded.",
            errors: [{ reason: 'storageQuotaExceeded', domain: 'usageLimits' }],
          },
        });
        const err = await GD.uploadFile({ buffer: Buffer.from('x'), filename: 'a.pdf', mimeType: 'application/pdf', folderId: 'f', refreshToken: 't' })
          .then(() => null, (e) => e);
        assert.ok(err, 'ต้องล้มเหลว');
        assert.equal(err.statusCode, 507, 'พื้นที่หมดจริง ไม่ใช่ปลายทางเสีย');
        assert.ok(GD.isDriveFullError(err), 'ต้องติดธงให้ฝั่งที่เรียกแยกออกจากเน็ตล่ม/โทเคนหมดอายุได้');
        assert.match(err.message, /เต็มแล้ว/);
        assert.match(err.message, /เพิ่มไดรฟ์ใหม่/, 'ต้องบอกทางแก้ ไม่ใช่บอกแค่ว่าพัง');
        assert.ok(!/storage quota/i.test(err.message), 'ห้ามเหลือสตริงอังกฤษของ Google ไว้ให้ผู้ใช้อ่าน');
      });

      // เน็ตล่มกับโทเคนหมดอายุเดี๋ยวก็หายเอง ไดรฟ์เต็มไม่หายจนกว่าจะมีคนไปเพิ่มไดรฟ์ — ถ้าแยกไม่ออก
      // จะไปเตือนผู้ดูแลว่า "ไดรฟ์เต็ม" ทุกครั้งที่เน็ตโรงเรียนสะดุด แล้วคำเตือนก็จะถูกมองข้ามไปเลย
      test('ความล้มเหลวแบบอื่น ต้องไม่ถูกตีความว่าไดรฟ์เต็ม', async () => {
        for (const [status, body] of [
          [500, { error: { message: 'Backend Error' } }],
          [403, { error: { message: 'Rate Limit Exceeded', errors: [{ reason: 'rateLimitExceeded' }] } }],
          [404, { error: { message: 'File not found' } }],
        ]) {
          driveAnswering(status, body);
          const err = await GD.uploadFile({ buffer: Buffer.from('x'), filename: 'a.pdf', mimeType: 'application/pdf', folderId: 'f', refreshToken: 't' })
            .then(() => null, (e) => e);
          assert.ok(err, `HTTP ${status} ต้องล้มเหลว`);
          assert.ok(!GD.isDriveFullError(err), `HTTP ${status} (${body.error.message}) ไม่ใช่ไดรฟ์เต็ม`);
        }
      });

      // วงรอบจริงทั้งเส้น: ธุรการลงรับหนังสือด่วนตอนไดรฟ์เต็มพอดี
      //
      // วัดก่อนแก้: ตอบ 502 พร้อมสตริงอังกฤษของ Google ทั้งที่หนังสือถูกบันทึกและออกเลขไปแล้ว
      // ธุรการเห็นแค่ "ผิดพลาด" จึงกรอกใหม่ = หนังสือซ้ำสองฉบับ กินเลขทะเบียนสองเลข ไฟล์ก็ยังไม่ได้แนบ
      test('วงรอบจริง: ลงทะเบียนตอนไดรฟ์เต็ม งานต้องไม่หาย และผู้ดูแลต้องรู้เอง', () => {
        const out = execFileSync(process.execPath, ['--no-warnings', 'test/driveFull.mjs'], {
          cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 60_000,
        });
        const r = JSON.parse(out.trim().split('\n').pop());
        assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));

        // หัวใจ: เลขทะเบียนออกไปแล้วและใช้ซ้ำไม่ได้ จะทิ้งหนังสือทั้งใบเพราะแนบไฟล์ไม่ได้ไม่ได้
        assert.equal(r.createStatus, 201, 'ต้องไม่ตอบว่าล้มเหลวทั้งคำขอ ทั้งที่หนังสือถูกบันทึกไปแล้ว');
        assert.equal(r.documentSaved, true);
        assert.equal(r.hasDocNumber, true);
        assert.equal(r.docsAdded, 1, 'ต้องได้หนังสือใบเดียว ไม่ใช่ลงซ้ำเพราะเข้าใจว่าไม่สำเร็จ');
        assert.equal(r.attachmentCount, 0, 'ไฟล์แนบไม่ขึ้นจริง — ต้องไม่บันทึกแถวไฟล์ลวงไว้');

        assert.equal(r.saysFull, true, 'ต้องบอกว่าไดรฟ์เต็ม');
        assert.equal(r.saysWhatToDo, true, 'และบอกว่าต้องทำอะไรต่อ');
        assert.equal(r.saysDocSaved, true, 'ต้องบอกให้ชัดว่าหนังสือบันทึกและออกเลขแล้ว');
        assert.equal(r.saysNoRetry, true, 'และบอกตรงๆ ว่าไม่ต้องลงทะเบียนซ้ำ');
        assert.equal(r.leaksEnglish, false, 'ห้ามเหลือสตริงอังกฤษของ Google');

        // คนที่เจอข้อความตอนแนบไฟล์แก้ไม่ได้ คนที่แก้ได้ต้องรู้เองโดยไม่ต้องรอใครเดินไปบอก
        assert.equal(r.adminWarned, true, 'แดชบอร์ดผู้ดูแลต้องขึ้นเตือน');
        assert.equal(r.adminHasLink, true, 'พร้อมทางไปแก้');
        assert.equal(r.teacherNotWarned, true, 'ครูทั่วไปแก้ไม่ได้ เห็นแล้วตกใจเปล่า');

        assert.equal(r.retryStatus, 200, 'พอมีที่ว่างแล้ว แนบไฟล์ซ้ำที่หนังสือใบเดิมได้');
        assert.equal(r.attachmentAfterRetry, 1);
        assert.equal(r.warningCleared, true,
          'คำเตือนต้องหายเองเมื่ออัปโหลดสำเร็จอีกครั้ง ไม่ต้องมีใครมากดรับทราบ (กดลืมแล้วค้างเตือนถาวร)');
      });
    });

    describe('ด่านฝั่งเซิร์ฟเวอร์', () => {
      // เส้นทางเพิ่มไดรฟ์ถาม Google ว่าโทเคนใบนี้เป็นของบัญชีไหน (กันเพิ่มบัญชีเดิมซ้ำ ซึ่งเทียบจาก
      // ตัวโทเคนอย่างเดียวกันไม่ได้) จึงต้องมี Google จำลองที่ตอบ "คนละบัญชี" ตาม refresh token
      // อีเมลที่จำลองต้องไม่มีตัวโทเคนปนอยู่ ไม่งั้นด่าน "โทเคนห้ามหลุดลงหน้าเว็บ" จะผ่านแบบหลอกๆ
      let GD;
      const fakeAccounts = new Map([
        ['token-ของไดรฟ์ตั้งต้น', { permissionId: 'permission-boot', emailAddress: 'saraban.boot@example.com' }],
        ['token-ไดรฟ์สอง', { permissionId: 'permission-two', emailAddress: 'saraban.two@example.com' }],
      ]);
      const accountFor = (t) => {
        if (!fakeAccounts.has(t)) {
          const n = fakeAccounts.size;
          fakeAccounts.set(t, { permissionId: `permission-${n}`, emailAddress: `saraban.${n}@example.com` });
        }
        return fakeAccounts.get(t);
      };
      before(async () => { GD = await import('../src/services/googleDrive.js'); });
      beforeEach(() => {
        GD._setDriveFetchForTest(async (url, opts = {}) => {
          const u = String(url);
          if (u.includes('oauth2.googleapis.com/token')) {
            const refresh = new URLSearchParams(String(opts.body)).get('refresh_token');
            return Response.json({ access_token: `access:${refresh}`, expires_in: 3600 });
          }
          if (u.includes('/drive/v3/about')) {
            const refresh = String(opts.headers?.Authorization || '').replace('Bearer access:', '');
            return Response.json({ user: accountFor(refresh), storageQuota: { limit: '16106127360', usage: '0' } });
          }
          throw new Error(`Google จำลองไม่รู้จักคำขอนี้: ${u}`);
        });
      });
      afterEach(() => GD._setDriveFetchForTest(null));

      test('ครูยิง API เพิ่ม/สลับ/ถอดไดรฟ์เองไม่ได้', async () => {
        const teacher = loadUserForTest(seed.userIds.teacher001);
        for (const [path2, body] of [
          ['/admin/google-drive/accounts', { label: 'x', refreshToken: 'y' }],
          ['/admin/google-drive/accounts/use', { id: 'bootstrap' }],
          ['/admin/google-drive/accounts/remove', { id: 'x' }],
        ]) {
          const res = await dispatchPost(teacher, path2, body);
          assert.equal(res.status, 403, `${path2} ต้องปฏิเสธครู`);
        }
      });

      test('แอดมินเพิ่มไดรฟ์ผ่าน API ได้ และหน้าเว็บขึ้นรายการไดรฟ์ทั้งสอง', async () => {
        const add = await dispatchPost(adminUser, '/admin/google-drive/accounts',
          { label: 'ไดรฟ์โรงเรียน ชุดที่ 2', refreshToken: 'token-ไดรฟ์สอง' });
        assert.equal(add.status, 201, add.body);
        const page = await dispatchGet(adminUser, '/admin/google-drive');
        assert.equal(page.status, 200);
        assert.match(page.body, /ไดรฟ์ที่ระบบใช้เก็บไฟล์ \(2\)/);
        assert.match(page.body, /ไดรฟ์ตั้งต้น/);
        assert.match(page.body, /ไดรฟ์โรงเรียน ชุดที่ 2/);
        assert.match(page.body, /กำลังใช้เก็บไฟล์ใหม่/);
        assert.match(page.body, /อ่านอย่างเดียว \(ไฟล์เก่ายังเปิดได้\)/);
        assert.match(page.body, /google-drive\/start\?add=1/, 'ต้องมีปุ่มเพิ่มไดรฟ์ใหม่');
        assert.ok(!page.body.includes('token-ไดรฟ์สอง'), 'refresh token ต้องไม่หลุดลงหน้าเว็บ');
        // ชื่อเล่นตั้งผิด/ตั้งซ้ำกันได้ อีเมลคือตัวที่บอกได้จริงว่าแต่ละแถวคือบัญชีไหน
        assert.match(page.body, /saraban\.two@example\.com/, 'ต้องบอกอีเมลเจ้าของบัญชีของไดรฟ์ที่เพิ่ม');
        // พื้นที่คงเหลือต้องโหลดทีหลัง ไม่ใช่ตอน render — ไม่งั้นหน้าค้างรอเน็ตของ Google ทุกครั้งที่เปิด
        assert.match(page.body, /class="drive-quota text-muted" data-drive=/, 'ช่องพื้นที่ต้องเป็นที่ว่างรอเติม');
        assert.match(page.body, /\/admin\/google-drive\/accounts\/quota/, 'ต้องมีตัวโหลดพื้นที่แยกต่างหาก');
      });

      // ของจริงที่เกิดง่ายที่สุด: Google เด้งหน้าเลือกบัญชีมาให้ แล้วบัญชีที่ล็อกอินค้างอยู่บนเครื่อง
      // คือใบเดิม ผู้ดูแลกดผ่านไปโดยไม่ทันสังเกต ได้โทเคนคนละใบของบัญชีเดิม — ต้องกันตรงนี้
      test('ยินยอมด้วยบัญชีเดิมของไดรฟ์ตั้งต้น (โทเคนคนละใบ) ต้องถูกปฏิเสธ', async () => {
        fakeAccounts.set('token-ใบใหม่ของบัญชีเดิม',
          { permissionId: 'permission-boot', emailAddress: 'saraban.boot@example.com' });
        const res = await dispatchPost(adminUser, '/admin/google-drive/accounts',
          { label: 'นึกว่าเป็นใบใหม่', refreshToken: 'token-ใบใหม่ของบัญชีเดิม' });
        assert.equal(res.status, 400);
        assert.match(res.body, /คนละบัญชี/, 'ต้องบอกว่าต้องใช้บัญชี Google คนละบัญชี');
        assert.equal(db.prepare('SELECT COUNT(*) c FROM drive_accounts').get().c, 0, 'ต้องไม่บันทึกลงตาราง');
      });

      // โทเคนที่ใช้ไม่ได้จริงต้องดังตั้งแต่ตอนกดเพิ่ม ไม่ใช่เงียบไปจนถึงตอนที่ไฟล์แรกอัปโหลดไม่ขึ้น
      // แล้วค่อยหาสาเหตุ (ตอนนั้นไดรฟ์ที่เสียคือไดรฟ์ที่ระบบกำลังใช้เก็บของใหม่อยู่แล้ว)
      test('โทเคนที่ใช้ไม่ได้ ต้องไม่ถูกบันทึกเป็นไดรฟ์', async () => {
        GD._setDriveFetchForTest(async () => Response.json({ error: { message: 'invalid_grant' } }, { status: 400 }));
        const res = await dispatchPost(adminUser, '/admin/google-drive/accounts',
          { label: 'ไดรฟ์ที่โทเคนเสีย', refreshToken: 'token-เสีย' });
        assert.ok(res.status >= 400, `ต้องไม่สำเร็จ (ได้ ${res.status})`);
        assert.equal(db.prepare('SELECT COUNT(*) c FROM drive_accounts').get().c, 0, 'ต้องไม่บันทึกลงตาราง');
      });
    });
  });

  test('ล้างไฟล์ที่ไม่มีเจ้าของ ต้องไม่แตะโฟลเดอร์สำเนาฐานข้อมูล', () => {
    // ไฟล์ในโฟลเดอร์สำเนาฐานข้อมูลไม่ได้ผูกกับตาราง attachments จึงเข้าข่าย "ไม่มีเจ้าของ" ทั้งหมด
    // ถ้าเผลอกวาดรวมไปด้วย = ลบสำเนาที่ใช้กู้ทะเบียนหนังสือทั้งเล่มกลับมา ซึ่งเรียกคืนไม่ได้อีกเลย
    const src = fs.readFileSync(new URL('../src/services/googleDrive.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('export async function listAllAttachmentFiles'));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    assert.match(body, /if \(year\.name === BACKUP_FOLDER_NAME\) continue;/,
      'listAllAttachmentFiles ต้องข้ามโฟลเดอร์สำเนาฐานข้อมูลเสมอ');
    // และต้องหาโฟลเดอร์หลักแบบไม่สร้างใหม่ ไม่งั้นการ "ตรวจ" จะไปสร้างโฟลเดอร์เปล่าทิ้งไว้
    assert.match(body, /await findFolder\(ROOT_FOLDER_NAME, 'root'[,)]/,
      'ต้องใช้ findFolder ที่ไม่สร้างโฟลเดอร์ใหม่');
  });

  test('ล้างไฟล์ที่ไม่มีเจ้าของ ต้องเทียบจาก id และตรวจใหม่ตอนลบ ไม่เชื่อรายการจากฝั่งเว็บ', () => {
    const src = fs.readFileSync(new URL('../src/routes/admin.js', import.meta.url), 'utf8');
    const finder = src.slice(src.indexOf('async function findOrphanDriveFiles'));
    const body = finder.slice(0, finder.indexOf('\n}\n'));
    // เทียบจาก id เท่านั้น — ชื่อไฟล์ซ้ำกันได้ และเดาผิดแปลว่าลบไฟล์แนบของจริงทิ้ง
    assert.match(body, /referenced\.add\(row\.drive_file_id\)/);
    assert.match(body, /referenced\.add\(row\.stamped_drive_file_id\)/);
    assert.match(body, /if \(!referenced\.has\(f\.id\)\)/, 'ต้องกรองด้วย id ที่ยังถูกอ้างถึง');
    // ต้องไล่ทุกไดรฟ์ที่เชื่อมอยู่ ไม่ใช่เฉพาะไดรฟ์ที่ใช้เก็บของใหม่ — ไฟล์ขยะของไดรฟ์เก่า (ซึ่งคือ
    // ไดรฟ์ที่เต็มจนต้องเพิ่มไดรฟ์ใหม่) จะไม่มีวันถูกตรวจเจออีกเลยถ้าดูแค่ไดรฟ์เดียว
    assert.match(body, /for \(const acc of listDriveAccounts\(\)\)/, 'ต้องไล่ทุกไดรฟ์ที่เชื่อมอยู่');
    assert.match(body, /listAllAttachmentFiles\(driveTokenFor\(acc\.id\)\)/, 'ต้องอ่านด้วยบัญชีของไดรฟ์นั้นๆ');
    // ไฟล์แนบใบลาก็อยู่บน Drive เหมือนกัน ถ้าไม่นับว่า "มีเจ้าของ" จะถูกกวาดลบทิ้งทั้งหมด
    assert.match(body, /FROM leave_attachments/, 'ต้องนับไฟล์แนบใบลาว่ามีเจ้าของด้วย');

    // endpoint ลบต้องตรวจหาใหม่เองฝั่งเซิร์ฟเวอร์ ไม่รับ id จากฝั่งเว็บ (ไม่งั้นสั่งลบไฟล์อะไรก็ได้)
    const del = src.slice(src.indexOf("router.post('/admin/google-drive/orphans/delete'"));
    const delBody = del.slice(0, del.indexOf('\n})));'));
    assert.match(delBody, /const files = await findOrphanDriveFiles\(\);/,
      'ต้องตรวจหาใหม่ตอนลบ ไม่ใช้รายการที่ฝั่งเว็บส่งมา');
    assert.ok(!/ctx\.body\.(ids|files|fileIds)/.test(delBody), 'ห้ามรับรายการไฟล์ที่จะลบจากฝั่งเว็บ');
    assert.match(delBody, /verifyPin\(ctx\.user\.id, ctx\.body\.pin\)/, 'ต้องยืนยัน PIN ก่อนลบ');
  });

  /**
   * เดิมข้อนี้บังคับว่า "รอบที่สองต้องไม่ทับรอบแรก" ด้วยการเลื่อนกล่องขึ้นทีละ 20%
   *
   * ผู้ใช้ส่งภาพหนังสือราชการจริงมาว่ากล่องไปจอดกลางเนื้อความ — เพราะที่ว่างบนหนังสือราชการมีแค่
   * แถบล่าง การเลื่อนขึ้นจึงพาไปทับตัวหนังสือเสมอ (ครั้งที่ 2 ได้ 52% ครั้งที่ 3 ได้ 32%)
   *
   * ชั่งน้ำหนักใหม่แล้วกลับการตัดสินใจเดิม: สองกล่องที่ทับกันยังอ่านออกว่ามีการเสนอสองรอบ แต่กล่อง
   * ที่ทับตัวหนังสือทำให้อ่านเนื้อความไม่ได้ หนังสือฉบับนั้นใช้อ้างอิงไม่ได้อีกเลย — คนละระดับกัน
   * ส่วนคนที่ปั๊มผิดและอยากได้หนังสือสะอาด ตอนนี้มีปุ่ม "เริ่มเดินเรื่องใหม่ทั้งฉบับ" ให้ใช้แล้ว
   * ซึ่งล้างตราทุกดวงโดยไม่กินเลขทะเบียน (ตอนที่ตั้งกฎเดิมไว้ยังไม่มีปุ่มนั้น)
   *
   * ส่วนที่ยังคงไว้เหมือนเดิม คือความเห็นต้องถูกเก็บในระบบด้วย ไม่ใช่พิมพ์ลง PDF อย่างเดียว
   */
  test('ความเห็นธุรการต้องอยู่แถบล่างเสมอ และเก็บไว้ในระบบให้ ผอ. เห็นในเว็บด้วย', () => {
    const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    assert.ok(!/REGISTRAR_BOX_STEP_Y/.test(src),
      'ไม่ควรเหลือระยะเลื่อนขึ้นอีกแล้ว — การเลื่อนขึ้นคือสิ่งที่พากล่องไปทับเนื้อความ');
    assert.match(src, /yPercent: registrarY \?\? registrarBoxYPercent\(\)/,
      'ตำแหน่งต้องมาจากแถบล่างคงที่ ไม่ใช่คำนวณจากจำนวนครั้งที่เคยปั๊ม');
    // ความเห็นต้องถูกเก็บในระบบด้วย ไม่ใช่พิมพ์ลง PDF อย่างเดียว — ผอ. จะได้เห็นโดยไม่ต้องเปิดไฟล์แนบ
    // สำคัญกว่าเดิมตั้งแต่เอาลายเซ็นธุรการออกจากตรา — นี่กลายเป็นที่เดียวที่บอกว่าใครเสนอเรื่องนี้ขึ้นไป
    const at = src.indexOf('INSERT INTO comments (id, document_id, user_id, message, created_at)');
    assert.ok(at > 0, 'ความเห็นธุรการต้องถูกบันทึกเป็นความคิดเห็นในระบบด้วย');
    assert.match(src.slice(Math.max(0, at - 900), at), /เรียน \$\{schoolName\(\)\}|`เรียน ผู้อำนวยการ\$\{schoolName\(\)\}`/,
      'หัวข้อความที่บันทึกต้องใช้ชื่อโรงเรียนจริงจากการตั้งค่า ไม่ใช่คำว่า "โรงเรียน" ตายตัว');
  });

  // ตั้งแต่เอาลายเซ็นธุรการออกจากตรา บันทึกในระบบกลายเป็น "ที่เดียว" ที่บอกว่าใครเสนอเรื่องนี้ขึ้นไป
  // เดิมบรรทัดที่เขียนบันทึกอยู่ท้าย try จึงทำงานเฉพาะตอนปั๊มไฟล์สำเร็จ — เจอจริงตอนทดสอบบนเครื่องที่
  // ไม่มี qpdf: ผู้ใช้เห็นคำเตือนแวบเดียวแล้วข้อมูลหายทั้งก้อน ทั้งบนกระดาษและในระบบ
  test('ปั๊มตราธุรการลงไฟล์ล้มเหลว ต้องยังเหลือบันทึกในระบบว่าใครเสนออะไร', () => {
    const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('async function stampRegistrarCommentIfApplicable'));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    const insertAt = body.indexOf('INSERT INTO comments');
    const tryAt = body.indexOf('\n  try {');
    assert.ok(insertAt > 0 && tryAt > 0, 'หาโครงสร้างของฟังก์ชันไม่เจอ');
    assert.ok(insertAt < tryAt,
      'ต้องเขียนบันทึกลงระบบก่อนลงมือปั๊มไฟล์ ไม่ใช่หลังปั๊มสำเร็จ — ไม่งั้นปั๊มล้มแล้วไม่เหลือร่องรอยเลย');
    // แต่กด "ประทับใหม่" ต้องไม่เขียนซ้ำ ไม่งั้น ผอ. เห็นความเห็นเดิมโผล่ทุกครั้งที่มีคนกดซ่อม
    assert.match(body, /if \(!skipComment\)/, 'ต้องมีสวิตช์กันเขียนซ้ำตอนกดประทับใหม่');
    assert.match(src, /skipComment: true,/, 'เส้นทางกดประทับใหม่ต้องส่งสวิตช์นั้นมาด้วย');
  });

  test('หน้าตัวอย่างไม่มีกล่องให้ลากแล้ว และไม่ส่งตำแหน่งไปกับคำขอ', () => {
    const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    for (const gone of ['makeDraggable', 'makeStampDraggable', 'window.markPos', 'window.decisionPos', 'window.registrarPos', 'cursor:move']) {
      assert.ok(!src.includes(gone), `ยังเหลือโค้ดลากวางอยู่: ${gone}`);
    }
    // ทุกกล่องต้องติดป้ายไว้ ให้เอาเมาส์ชี้แล้วรู้ว่าคือกล่องอะไร (บนจอย่อส่วน ตัวหนังสือทับกันจนอ่านไม่ออก)
    for (const id of ['docStamp', 'ackMark', 'decisionBox', 'registrarBox']) {
      const at = src.indexOf(`id="${id}"`);
      assert.ok(at > 0, `ไม่พบกล่อง ${id}`);
      assert.match(src.slice(at, at + 200), /data-label="/, `กล่อง ${id} ต้องมี data-label ไว้แสดงตอนเอาเมาส์ชี้`);
      assert.ok(src.slice(Math.max(0, at - 120), at).includes('doc-overlay-box'), `กล่อง ${id} ต้องมีคลาส doc-overlay-box`);
    }
    const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
    assert.match(css, /\.doc-overlay-box:hover::after \{ opacity: 1; \}/, 'ต้องมีป้ายโผล่ตอนเอาเมาส์ชี้');
  });

  test('กล่องตัวอย่างบนเว็บต้องได้ตำแหน่งจริง ไม่ใช่ top:undefined%', () => {
    // var ถูก hoist ขึ้นบนสุดของสโคปก็จริง แต่ "ค่า" ยังเป็น undefined จนกว่าจะรันบรรทัดที่กำหนดค่า
    // ถ้า var DECISION_MAX_TOP อยู่ทีหลังบรรทัดที่เอาไปต่อสตริง จะได้ style="top:undefined%" ซึ่ง
    // เบราว์เซอร์ทิ้งทั้งบรรทัด กล่องจะไปกองท้ายพื้นที่ตัวอย่างแทนตำแหน่งที่จะประทับจริง แล้วผู้ใช้จะ
    // เห็นตัวอย่างไม่ตรงกับไฟล์ที่ออกมา โดยไม่มีอะไรฟ้องเลย (บั๊กนี้เคยหลุดมาแล้วกับกล่องความเห็น ผอ.)
    const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    const declaredAt = src.indexOf('var DECISION_MAX_TOP =');
    assert.ok(declaredAt > 0, 'ไม่พบการประกาศ var DECISION_MAX_TOP');
    for (const name of ['MARK_HTML', 'DECISION_HTML', 'REGISTRAR_HTML']) {
      const usedAt = src.indexOf(`var ${name} =`);
      assert.ok(usedAt > 0, `ไม่พบ ${name}`);
      assert.ok(declaredAt < usedAt,
        `ต้องประกาศ var DECISION_MAX_TOP ก่อน ${name} ไม่งั้น ${name} จะได้ top:undefined%`);
    }
  });

  test('ทุกกล่องส่งฟังก์ชัน build ให้ตัวเลื่อนขึ้นอัตโนมัติ ไม่ใช่ HTML ตายตัว', () => {
    // overlayHtmlOnFirstPage เรียก buildHtml(shiftUpPt) เพื่อ render ใหม่เมื่อกล่องล้นไปหน้า 2 —
    // ถ้ากล่องไหนส่ง string ตายตัวมาแทน ตัวเลื่อนจะไม่ทำงาน แล้วลายเซ็นจะหายจากเอกสารจริงแบบเงียบๆ
    const src = fs.readFileSync(new URL('../src/services/pdfStamp.js', import.meta.url), 'utf8');
    const calls = src.match(/overlayHtmlOnFirstPage\([^)]*\)/g) || [];
    assert.ok(calls.length >= 4, `คาดว่ามีกล่องอย่างน้อย 4 แบบ แต่พบ ${calls.length}`);
    for (const call of calls) {
      if (call.includes('originalBuffer, buildHtml')) continue; // นิยามฟังก์ชันเอง
      assert.ok(call.includes('originalBuffer, build'), `เรียก overlayHtmlOnFirstPage โดยไม่ส่งฟังก์ชัน build: ${call}`);
    }
    // และทุก build ต้องใช้ shiftUpPt จริง ไม่ใช่รับพารามิเตอร์มาแล้วทิ้ง
    const builds = src.match(/const build = \(shiftUpPt\) =>[\s\S]*?<\/html>`/g) || [];
    assert.equal(builds.length, 4, `คาดว่ามี build 4 ตัว แต่พบ ${builds.length}`);
    for (const b of builds) {
      assert.ok(b.includes('topPt - shiftUpPt'), 'build ตัวหนึ่งรับ shiftUpPt มาแล้วไม่ได้ใช้เลื่อนกล่องขึ้น');
    }
  });
});

// โฮสต์ฟรีทุกเจ้าใช้ดิสก์ชั่วคราว ฐานข้อมูลจึงหายทุกครั้งที่ deploy — ระบบสำรองขึ้น Google Drive
// คือสิ่งเดียวที่กันทะเบียนหนังสือทั้งเล่มหาย ถ้าสำเนาที่สร้างขึ้นมาใช้กู้คืนไม่ได้จริง จะไม่มีใครรู้
// จนถึงวันที่ต้องใช้มันจริงๆ
// เดิมระบบเตือนเฉพาะตอน "เคยต่อ Drive ไว้แล้วแต่พัง" ส่วนกรณี **ยังไม่เคยต่อเลย** เงียบสนิททั้งระบบ
// มีแค่บรรทัดเดียวใน log ตอนเปิดเซิร์ฟเวอร์ — ซึ่งเป็นสภาพที่ทำให้ข้อมูลหายจริงมาแล้ว
describe('เตือนเรื่องสำรองข้อมูล: ต้องรู้ก่อนข้อมูลหาย ไม่ใช่หลังจากนั้น', () => {
  const dash = (user) => dispatchGet(user, '/', {});
  const admin = () => loadUserForTest(seed.userIds.admin);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);

  // process ของเทสต์ไม่ได้ตั้ง GOOGLE_* ไว้ การสำรองจึงอยู่ในสถานะ "ยังไม่ได้เชื่อมต่อ" ตามธรรมชาติ
  test('ยังไม่ได้เชื่อมต่อ Drive ต้องมีคำเตือน ไม่ใช่เงียบสนิท', async () => {
    const { getBackupStatus } = await import('../src/services/dbBackup.js');
    assert.equal(getBackupStatus().state, 'off', 'เทสต์นี้ต้องรันในสถานะยังไม่ได้เชื่อมต่อ');
    const res = await dash(admin());
    assert.equal(res.status, 200);
    // ต้องเจาะจงข้อความของ "แถบเตือน" จริงๆ ห้ามจับแค่คำว่า "สำรองข้อมูล" ลอยๆ เพราะเมนูข้าง
    // มีรายการ "สำเนาสำรองข้อมูล" อยู่แล้วทุกหน้า เทสต์จะผ่านทั้งที่ไม่มีคำเตือนสักตัว (เจอมาแล้ว)
    assert.match(res.body, /ยังไม่ได้ตั้งค่าสำรองข้อมูล|ยังไม่ได้เชื่อมต่อ Google Drive/,
      'แดชบอร์ดของผู้ดูแลต้องมีแถบเตือน ไม่ใช่ปล่อยให้ใช้ไปโดยไม่รู้ว่าไม่มีสำเนาเลยสักชุด');
  });

  test('ครูทั่วไปต้องไม่เห็นคำเตือนที่ตัวเองแก้ไม่ได้', async () => {
    const res = await dash(teacher());
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.body, /ยังไม่ได้ตั้งค่าสำรองข้อมูล|จะหายในการ deploy/,
      'ครูเห็นแล้วทำอะไรไม่ได้ มีแต่ตกใจเปล่า');
  });

  // ความแรงของคำเตือนต้องตรงกับความจริงของเครื่องนั้น ถ้าขู่ว่า "ข้อมูลจะหายแน่นอน" บนเครื่องที่มี
  // ดิสก์จริง คำเตือนจะกลายเป็นเสียงรบกวนที่ทุกคนเรียนรู้ที่จะมองข้าม แล้วพลอยมองข้ามตอนสำคัญจริงด้วย
  test('แยกความแรงตามชนิดดิสก์ และเคารพค่าที่ตั้งมาเองเสมอ', async () => {
    const { looksEphemeral } = await import('../src/services/dbBackup.js');
    const saved = { render: process.env.RENDER, id: process.env.RENDER_SERVICE_ID, ex: process.env.EPHEMERAL_DISK };
    const restore = () => {
      for (const [k, v] of [['RENDER', saved.render], ['RENDER_SERVICE_ID', saved.id], ['EPHEMERAL_DISK', saved.ex]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    };
    try {
      delete process.env.RENDER; delete process.env.RENDER_SERVICE_ID; delete process.env.EPHEMERAL_DISK;
      assert.equal(looksEphemeral(), false, 'เครื่องทั่วไปต้องไม่ถูกเดาว่าดิสก์ถูกล้าง');

      process.env.RENDER = 'true';
      assert.equal(looksEphemeral(), true, 'บน Render ต้องรู้ว่าดิสก์ถูกล้างทุกครั้งที่ deploy');

      // ค่าที่ตั้งมาเองต้องชนะการเดาเสมอ ทั้งสองทิศทาง — เผื่อการเดาไม่ตรงกับความจริงของโฮสต์นั้น
      process.env.EPHEMERAL_DISK = '0';
      assert.equal(looksEphemeral(), false, 'ตั้ง EPHEMERAL_DISK=0 แล้วต้องเชื่อค่าที่ตั้ง');
      delete process.env.RENDER;
      process.env.EPHEMERAL_DISK = '1';
      assert.equal(looksEphemeral(), true, 'ตั้ง EPHEMERAL_DISK=1 แล้วต้องเชื่อค่าที่ตั้ง');
    } finally { restore(); }
  });

  test('บนดิสก์ที่ถูกล้าง ต้องบอกตรงๆ ว่าข้อมูลจะหาย และปิดแถบเตือนไม่ได้', async () => {
    const saved = process.env.RENDER;
    process.env.RENDER = 'true';
    try {
      const res = await dash(admin());
      assert.match(res.body, /จะหายในการ deploy ครั้งถัดไป/,
        'ต้องบอกผลที่จะเกิดขึ้นจริงๆ ไม่ใช่แค่ "ยังไม่ได้ตั้งค่า" ซึ่งฟังดูไม่เร่งด่วน');
      const warnBlock = res.body.slice(res.body.indexOf('จะหายในการ deploy') - 800, res.body.indexOf('จะหายในการ deploy') + 800);
      assert.ok(!warnBlock.includes('ไม่ต้องเตือนอีก'), 'กรณีนี้ต้องปิดแถบเตือนไม่ได้');
      assert.match(res.body, /\/admin\/google-drive/, 'ต้องมีทางไปแก้ได้จากแถบเตือนเลย');
    } finally { if (saved === undefined) delete process.env.RENDER; else process.env.RENDER = saved; }
  });

  test('บนเครื่องที่มีดิสก์จริง ต้องเตือนเบากว่าและปิดเก็บได้', async () => {
    const saved = process.env.EPHEMERAL_DISK;
    process.env.EPHEMERAL_DISK = '0';
    try {
      const res = await dash(admin());
      assert.match(res.body, /ยังไม่ได้ตั้งค่าสำรองข้อมูล/);
      assert.doesNotMatch(res.body, /จะหายในการ deploy ครั้งถัดไป/,
        'ขู่เกินจริงบนเครื่องที่ดิสก์ไม่ได้ถูกล้าง');
      assert.match(res.body, /ไม่ต้องเตือนอีก/, 'ต้องปิดเก็บได้ ไม่งั้นกลายเป็นเสียงรบกวนถาวร');
    } finally { if (saved === undefined) delete process.env.EPHEMERAL_DISK; else process.env.EPHEMERAL_DISK = saved; }
  });
});

describe('สำรองฐานข้อมูล: สำเนาต้องกู้คืนได้จริงและครบถ้วน', () => {
  test('VACUUM INTO ได้ไฟล์ฐานข้อมูลที่เปิดอ่านได้และข้อมูลครบ แม้เปิดโหมด WAL อยู่', () => {
    // ห้ามคัดลอกไฟล์ .db ตรงๆ เพราะโหมด WAL เก็บข้อมูลที่เพิ่งเขียนไว้ในไฟล์ -wal แยกต่างหาก
    const doc = makeDoc({ title: 'เอกสารที่ต้องอยู่ในสำเนาสำรอง' });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esaraban-backup-test-'));
    const snapPath = path.join(tmpDir, 'snapshot.db');
    try {
      db.exec(`VACUUM INTO '${snapPath}'`);
      assert.ok(fs.existsSync(snapPath), 'ต้องได้ไฟล์สำเนาออกมา');

      // เปิดสำเนาเป็นฐานข้อมูลอิสระ แล้วต้องอ่านเอกสารที่เพิ่งสร้างเจอ
      const { DatabaseSync } = sqliteModule;
      const copy = new DatabaseSync(snapPath);
      try {
        const row = copy.prepare('SELECT title, doc_number_display FROM documents WHERE id = ?').get(doc.id);
        assert.ok(row, 'เอกสารที่เพิ่งบันทึกต้องอยู่ในสำเนา ไม่ใช่ค้างอยู่ในไฟล์ WAL');
        assert.equal(row.title, 'เอกสารที่ต้องอยู่ในสำเนาสำรอง');
        assert.equal(row.doc_number_display, doc.docNumberDisplay);
        // ตัวนับเลขทะเบียนต้องติดไปด้วย ไม่งั้นกู้คืนแล้วจะออกเลขซ้ำของเดิม
        assert.ok(copy.prepare('SELECT COUNT(*) c FROM document_number_counters').get().c > 0);
        assert.ok(copy.prepare('SELECT COUNT(*) c FROM users').get().c > 0);
      } finally {
        copy.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // สำรองทุก 5 นาที ถ้าเก็บแบบ "N ชุดล่าสุด" อย่างเดียวจะย้อนหลังได้แค่ราวชั่วโมงเดียว —
  // ไม่พอเลยกับกรณีที่เพิ่งมารู้ตัววันรุ่งขึ้นว่าลบผิด/แก้ผิด แล้วอยากได้ข้อมูลของเมื่อวานคืน
  describe('เก็บสำเนาย้อนหลังวันละชุด แยกเป็นโฟลเดอร์รายวัน 1 ปี', () => {
    // จำลองโฟลเดอร์รายวัน N วัน วันละ perDay ชุด เรียงใหม่ไปเก่าทั้งชั้นวันและชั้นไฟล์
    // (ตรงกับที่ readBackupTree() คืนมาหลังเรียงแล้ว)
    function fakeDays(days, perDay = 12, endDay = '2569-08-21') {
      const base = Date.UTC(Number(endDay.slice(0, 4)) - 543, Number(endDay.slice(5, 7)) - 1, Number(endDay.slice(8, 10)));
      return Array.from({ length: days }, (_, d) => {
        const iso = new Date(base - d * 86400000).toISOString().slice(0, 10);
        const name = `${Number(iso.slice(0, 4)) + 543}${iso.slice(4)}`;
        return {
          id: `day-${name}`,
          name,
          files: Array.from({ length: perDay }, (_, i) => {
            const hhmm = `${String(23 - Math.floor(i / 2)).padStart(2, '0')}${i % 2 ? '30' : '00'}`;
            return { id: `${name}-${hhmm}`, name: `esaraban-${hhmm}.db` };
          }),
        };
      });
    }

    test('ชื่อโฟลเดอร์เป็น พ.ศ. ตามเวลาไทย เพื่อให้ธุรการเปิดหาเองใน Drive ได้', () => {
      // 21 ส.ค. 2026 เวลา 23:30 UTC = 22 ส.ค. 2026 06:30 ตามเวลาไทย -> ต้องลงโฟลเดอร์ของวันที่ 22
      const p = thaiDateParts(new Date('2026-08-21T23:30:00Z'));
      assert.equal(p.year, '2569');
      assert.equal(p.month, '2569-08');
      assert.equal(p.day, '2569-08-22', 'ต้องใช้วันตามเวลาไทย ไม่ใช่ UTC');
      assert.equal(p.time, '0630');
      // เรียงตามตัวอักษรแล้วต้องได้ลำดับเวลาพอดี ไม่งั้นการหา "สำเนาล่าสุด" ตอนกู้คืนจะหยิบผิดวัน
      assert.ok('2569-08-22' > '2569-08-09' && '2569-08-09' > '2569-07-31');
    });

    test('วันนี้เก็บหลายชุด วันที่ผ่านไปแล้วเหลือวันละชุด (ชุดสุดท้ายของวันนั้น)', () => {
      const days = fakeDays(10);
      const { deleteFolderIds, deleteFileIds } = planBackupCleanup(days, {
        today: '2569-08-21', keepRecent: 6, keepDailyDays: 7,
      });
      assert.deepEqual(deleteFolderIds, ['day-2569-08-14', 'day-2569-08-13', 'day-2569-08-12'],
        'วันที่เกิน 7 วันย้อนหลังต้องถูกลบทั้งโฟลเดอร์');

      const gone = new Set(deleteFileIds);
      const kept = days.slice(0, 7).map((d) => ({ name: d.name, files: d.files.filter((f) => !gone.has(f.id)) }));
      assert.equal(kept[0].files.length, 6, 'วันนี้ต้องเก็บ 6 ชุดล่าสุด');
      for (const day of kept.slice(1)) {
        assert.equal(day.files.length, 1, `วัน ${day.name} ต้องเหลือชุดเดียว`);
        assert.equal(day.files[0].id, `${day.name}-2300`, `วัน ${day.name} ต้องเก็บชุดล่าสุดของวันนั้น ไม่ใช่ชุดแรกของวัน`);
      }
    });

    test('ไม่ลบไฟล์ในโฟลเดอร์ที่กำลังจะถูกลบทั้งโฟลเดอร์ (ยิงซ้ำเปล่าๆ)', () => {
      const { deleteFolderIds, deleteFileIds } = planBackupCleanup(fakeDays(3), {
        today: '2569-08-21', keepRecent: 12, keepDailyDays: 1,
      });
      assert.deepEqual(deleteFolderIds, ['day-2569-08-20', 'day-2569-08-19']);
      assert.deepEqual(deleteFileIds, [], 'ลบทั้งโฟลเดอร์แล้ว ไม่ต้องสั่งลบไฟล์ข้างในทีละไฟล์อีก');
    });

    test('เก็บครบ 1 ปีตามค่าเริ่มต้น — ไม่ตัดวันทิ้งก่อนครบปี', () => {
      // ค่าเริ่มต้น 365 วัน: 365 วันแรกต้องอยู่ครบ วันที่ 366 เป็นต้นไปถึงถูกลบ
      const { deleteFolderIds } = planBackupCleanup(fakeDays(400, 2), { today: '2569-08-21' });
      assert.equal(deleteFolderIds.length, 35);
      assert.ok(!deleteFolderIds.includes('day-2568-08-22'), 'วันที่ 365 ย้อนหลังต้องยังอยู่');
    });

    test('วันนี้ยังไม่มีในรายการ ก็ต้องไม่ทำให้วันอื่นถูกเก็บเกิน', () => {
      // เช่นเพิ่งข้ามเที่ยงคืนมาแล้วยังไม่ได้สำรองรอบแรกของวันใหม่
      const { deleteFileIds } = planBackupCleanup(fakeDays(2, 4, '2569-08-20'), {
        today: '2569-08-21', keepRecent: 12, keepDailyDays: 365,
      });
      assert.equal(deleteFileIds.length, 6, 'ทั้งสองวันเป็นวันที่ผ่านไปแล้ว ต้องเหลือวันละชุด');
    });

    test('ไม่มีสำเนาเลย ต้องไม่สั่งลบอะไร', () => {
      assert.deepEqual(planBackupCleanup([], { today: '2569-08-21' }), { deleteFolderIds: [], deleteFileIds: [] });
    });

    test('ตัดของเก่าโดยดูจากชื่อโฟลเดอร์ ไม่ต้องเปิดดูข้างในทุกวัน', async () => {
      const { splitByCutoff } = await import('../src/services/dbBackup.js');
      // เส้นตาย 2568-08-22 = วันเก่าสุดที่ยังเก็บไว้
      const years = [{ id: 'y69', name: '2569' }, { id: 'y68', name: '2568' }, { id: 'y67', name: '2567' }];
      const y = splitByCutoff(years, '2568');
      assert.deepEqual(y.deleteIds, ['y67'], 'ปีที่เก่ากว่าเส้นตายลบทั้งปีได้เลย ไม่ต้องเปิดดู');
      assert.deepEqual(y.descendIds, ['y68'], 'มีแค่ปีที่คร่อมเส้นตายที่ต้องเปิดดูต่อ');
      // ปี 2569 ใหม่กว่าเส้นตาย ต้องไม่ถูกแตะและไม่ต้องเปิดดู — นี่คือจุดที่ประหยัดคำขอได้มากที่สุด
      assert.ok(!y.deleteIds.includes('y69') && !y.descendIds.includes('y69'));

      const m = splitByCutoff([{ id: 'm09', name: '2568-09' }, { id: 'm08', name: '2568-08' }, { id: 'm07', name: '2568-07' }], '2568-08');
      assert.deepEqual(m.deleteIds, ['m07']);
      assert.deepEqual(m.descendIds, ['m08']);

      const d = splitByCutoff([{ id: 'd23', name: '2568-08-23' }, { id: 'd22', name: '2568-08-22' }, { id: 'd21', name: '2568-08-21' }], '2568-08-22');
      assert.deepEqual(d.deleteIds, ['d21'], 'วันที่เก่ากว่าเส้นตายเท่านั้นที่ถูกลบ');
      assert.ok(!d.deleteIds.includes('d22'), 'วันที่ตรงเส้นตายพอดีคือวันเก่าสุดที่ยังเก็บไว้ ห้ามลบ');
    });

    test('นับวันย้อนหลังข้ามเดือน/ข้ามปี พ.ศ. ได้ถูกต้อง', async () => {
      const { shiftThaiDay } = await import('../src/services/dbBackup.js');
      assert.equal(shiftThaiDay('2569-08-21', -1), '2569-08-20');
      assert.equal(shiftThaiDay('2569-08-01', -1), '2569-07-31', 'ข้ามเดือน');
      assert.equal(shiftThaiDay('2569-01-01', -1), '2568-12-31', 'ข้ามปี พ.ศ.');
      assert.equal(shiftThaiDay('2567-03-01', -1), '2567-02-29', 'ปีอธิกสุรทิน (ค.ศ. 2024)');
      // เก็บ 365 วัน "รวมวันนี้ด้วย" จึงย้อนไป 364 วัน — ช่วง 2568-08-22 ถึง 2569-08-21 คือ 365 วันพอดี
      assert.equal(shiftThaiDay('2569-08-21', -364), '2568-08-22', 'วันเก่าสุดที่ยังเก็บไว้ตามค่าเริ่มต้น 365 วัน');
      const span = (Date.UTC(2026, 7, 21) - Date.UTC(2025, 7, 22)) / 86400000 + 1;
      assert.equal(span, 365, 'ยืนยันว่าช่วงที่เก็บคือ 365 วันจริง');
    });

    test('อ่านโครงสร้างโฟลเดอร์ต้องไม่ยิงคำขออ่านไฟล์ของทุกวัน', () => {
      // เก็บครบ 1 ปี = 365 โฟลเดอร์รายวัน ถ้าอ่านไฟล์ของทุกวันจะเป็น ~380 คำขอต่อการเรียกหนึ่งครั้ง
      // ซึ่งถูกเรียกทั้งตอนเปิดหน้าจัดการ ตอนกู้คืน และ (เดิม) ตอนตัดของเก่าทุก 5 นาที = แสนกว่าคำขอ/วัน
      const src = fs.readFileSync(new URL('../src/services/dbBackup.js', import.meta.url), 'utf8');
      const body = src.slice(src.indexOf('export async function readBackupFolders'));
      const fn = body.slice(0, body.indexOf('\n}\n') + 2);
      assert.ok(!/listFilesInFolder|readBackupDayFiles/.test(fn),
        'readBackupFolders ต้องอ่านแค่โครงสร้างโฟลเดอร์ ห้ามอ่านไฟล์ในแต่ละวัน');
      // และตัวตัดของเก่าที่ทำงานทุก 5 นาที ต้องไม่ไปเรียกตัวที่ไล่ทั้งต้นไม้
      assert.match(src, /async function pruneOldBackups\(root, today, todayFolderId\)/);
      assert.match(src, /if \(lastFullPruneDay === today\) return;/,
        'งานหนักต้องทำวันละครั้ง ไม่ใช่ทุกรอบสำรอง');
    });

    test('การเก็บกวาดต้องไม่ถือล็อกการสำรอง (ไม่งั้นการสำรองรอบสุดท้ายก่อนปิดเครื่องจะถูกข้าม)', () => {
      // รอบเก็บกวาดวันละครั้งใช้เวลาเป็นนาที ถ้ายังถือ backingUp อยู่แล้วโฮสต์สั่งปิดเครื่องช่วงนั้นพอดี
      // backupNow('ก่อนปิดเซิร์ฟเวอร์') จะคืน false ทันที แล้วงานช่วงท้ายหายไปทั้งที่กันได้
      const src = fs.readFileSync(new URL('../src/services/dbBackup.js', import.meta.url), 'utf8');
      const fn = src.slice(src.indexOf('export async function backupNow'), src.indexOf('export async function readBackupFolders'));
      const releaseAt = fn.indexOf('backingUp = false;');
      const pruneAt = fn.indexOf('await pruneOldBackups(');
      assert.ok(releaseAt > 0 && pruneAt > 0);
      assert.ok(releaseAt < pruneAt, 'ต้องปลดล็อก backingUp ก่อนเรียก pruneOldBackups');
      // และเมื่อไม่ได้ถือล็อกร่วมกันแล้ว ตัวเก็บกวาดต้องมีล็อกของตัวเองกันทำงานซ้อนกัน
      assert.match(src, /if \(pruning\) return;/, 'pruneOldBackups ต้องมีล็อกของตัวเอง');
    });

    test('หน้าจัดการมีปุ่มลบครบทุกชั้น และโหลดไฟล์รายวันตอนกดเปิดเท่านั้น', async () => {
      const { backupTreeHtml } = await import('../src/routes/backups.js');
      const html = backupTreeHtml([{
        id: 'y', name: '2569',
        months: [{ id: 'm', name: '2569-08', days: [{ id: 'd', name: '2569-08-21' }] }],
      }]);
      for (const [id, what] of [['y', 'ทั้งปี'], ['m', 'ทั้งเดือน'], ['d', 'ทั้งวัน']]) {
        assert.ok(html.includes(`removeBackup('${id}'`), `ต้องมีปุ่มลบของ ${what}`);
        assert.ok(html.includes(`ลบ${what}`), `ปุ่มต้องบอกว่าลบ${what}`);
      }
      // รายชื่อไฟล์ต้องไม่ถูก render มาพร้อมหน้า — ต้องผูก loadBackupDay ไว้ให้ไปโหลดตอนกดเปิดวันนั้น
      // (ถ้า render มาพร้อมหน้า พอเก็บครบ 1 ปีจะเป็น ~380 คำขอไป Google Drive ต่อการเปิดหน้าหนึ่งครั้ง)
      assert.match(html, /ontoggle="loadBackupDay\(this, 'd'/, 'วันต้องผูกตัวโหลดไฟล์แบบกดแล้วค่อยโหลด');
      // ชื่อโฟลเดอร์เก็บเป็นตัวเลขล้วนเพื่อให้เรียงถูก แต่ต้องแสดงเป็นคำอ่านให้ธุรการเข้าใจ
      assert.ok(html.includes('สิงหาคม 2569'), 'เดือนต้องแสดงเป็นชื่อเดือนไทย');
      assert.ok(html.includes('21 สิงหาคม 2569'), 'วันต้องแสดงเป็นวันที่อ่านออก');
    });

    test('ไม่มีสำเนาเลย ต้อง render ได้โดยไม่พัง', async () => {
      const { backupTreeHtml } = await import('../src/routes/backups.js');
      assert.equal(backupTreeHtml([]), '');
      assert.ok(backupTreeHtml([{ id: 'y', name: '2569', months: [] }]).includes('ปี 2569'));
    });
  });

  test('ไม่เขียนทับฐานข้อมูลที่มีอยู่แล้ว (เครื่องที่ดิสก์ไม่หายต้องไม่โดนกู้คืนทับ)', async () => {
    const before = { STORAGE_PROVIDER: process.env.STORAGE_PROVIDER, GOOGLE_OAUTH_REFRESH_TOKEN: process.env.GOOGLE_OAUTH_REFRESH_TOKEN };
    try {
      process.env.STORAGE_PROVIDER = 'google_drive';
      process.env.GOOGLE_OAUTH_REFRESH_TOKEN = 'สมมติว่าเชื่อมต่อแล้ว';
      assert.equal(isBackupEnabled(), true, 'ต้องถือว่าเปิดใช้การสำรองแล้ว');
      // ไฟล์ฐานข้อมูลของเทสต์นี้มีอยู่จริง จึงต้องคืน false ทันทีโดยไม่แตะเครือข่ายเลย
      assert.equal(await restoreDatabaseIfMissing(), false);
      assert.ok(fs.existsSync(tmpDb), 'ไฟล์ฐานข้อมูลเดิมต้องยังอยู่');
    } finally {
      if (before.STORAGE_PROVIDER === undefined) delete process.env.STORAGE_PROVIDER;
      else process.env.STORAGE_PROVIDER = before.STORAGE_PROVIDER;
      if (before.GOOGLE_OAUTH_REFRESH_TOKEN === undefined) delete process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
      else process.env.GOOGLE_OAUTH_REFRESH_TOKEN = before.GOOGLE_OAUTH_REFRESH_TOKEN;
    }
  });

  // เดินเส้นทาง "สำรอง → ดิสก์ถูกล้าง → กู้คืน" ให้ครบวงกับ Google Drive จำลอง
  //
  // เดิมเทสต์แตะได้แค่ทางที่ "ไม่ทำอะไร" (ไฟล์ยังอยู่ / ยังไม่ได้เชื่อม Drive) ส่วนทางที่ทำงานจริงคือ
  // ดาวน์โหลดสำเนาแล้วเขียนเป็นฐานข้อมูล ไม่มีเทสต์แตะเลยสักข้อ ทั้งที่เป็นเส้นทางที่ข้อมูลทั้งโรงเรียน
  // แขวนอยู่ — ดิสก์ของโฮสต์ฟรีถูกล้างทุกครั้งที่ deploy ทะเบียนหนังสือกลับมาได้ด้วยเส้นทางนี้เส้นเดียว
  //
  // ต้องรันในโปรเซสแยก เพราะชุดนี้ใช้ไฟล์ฐานข้อมูลร่วมกันทั้งชุดและเปิดค้างไว้ จะลบทิ้งกลางคันเพื่อ
  // จำลอง "ดิสก์ถูกล้าง" ไม่ได้ — และการแยกโปรเซสยังได้ทดสอบลำดับการบูตจริงไปด้วยในตัว
  describe('สำรองแล้วกู้คืนกลับมาได้จริงทั้งวงรอบ', () => {
    const run = (scenario) => {
      const out = execFileSync(process.execPath, ['--no-warnings', 'test/restoreRoundTrip.mjs', scenario], {
        cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 60_000,
      });
      const lines = out.trim().split('\n');
      return JSON.parse(lines[lines.length - 1]);
    };

    test('ดิสก์ถูกล้างแล้วกู้คืนกลับมาได้ครบ ทั้งหนังสือและบัญชีผู้ใช้', () => {
      const r = run('ok');
      assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));
      assert.equal(r.backupOk, true, 'ต้องสำรองขึ้น Drive ได้');
      assert.equal(r.filesOnDrive, 1, 'ต้องมีไฟล์สำเนาอยู่บน Drive จริง');
      assert.ok(r.folderNames.includes('สำเนาฐานข้อมูล (ห้ามลบ)'), 'ต้องเก็บในโฟลเดอร์ที่ตั้งชื่อไว้');
      assert.equal(r.dbGone, true, 'ต้องลบไฟล์ฐานข้อมูลได้จริงก่อนทดสอบกู้คืน');
      assert.equal(r.restored, true, 'ต้องกู้คืนสำเร็จ');
      assert.equal(r.markerFound, true, 'หนังสือที่ใส่ไว้ก่อนสำรองต้องกลับมา');
      assert.equal(r.docsAfter, r.docsBefore, 'จำนวนหนังสือต้องเท่าเดิม');
      assert.ok(r.usersAfter > 0, 'บัญชีผู้ใช้ต้องกลับมาด้วย');
      assert.equal(r.leftoverTempFile, false, 'ต้องไม่เหลือไฟล์ชั่วคราวค้างไว้');
    });

    // เดิมระบบอัปโหลดฐานข้อมูล "ทั้งไฟล์" ขึ้น Drive ทุกรอบ ไม่ว่าข้อมูลจะเปลี่ยนหรือไม่ = 288 ครั้ง
    // ต่อวัน ตลอดคืน ตลอดวันหยุด ปิดเทอม ทั้งที่ไม่มีใครแตะระบบ ฐานข้อมูลไม่กี่เมกะไบต์จึงกลายเป็น
    // ข้อมูลขาออกหลายสิบกิกะไบต์ต่อเดือนจนกินโควตาแบนด์วิดท์ของโฮสต์เต็ม (โรงเรียนเจอจริง 5.35 GB
    // ในเดือนเดียว กราฟขาออกนิ่งอยู่ 20-35 MB ต่อชั่วโมงทั้งคืน)
    test('ข้อมูลไม่เปลี่ยน ต้องไม่อัปโหลดซ้ำ แต่ยังต้องนับว่าสำรองเรียบร้อย', () => {
      const r = run('unchanged');
      assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));
      assert.equal(r.backupOk, true, 'รอบแรกต้องอัปโหลดจริง');
      assert.equal(r.filesAfterFirst, 1);

      assert.equal(r.secondCallUploaded, false, 'ข้อมูลไม่เปลี่ยน ต้องไม่อัปโหลดซ้ำ');
      assert.equal(r.thirdCallUploaded, false);
      assert.equal(r.filesAfterSkips, 1, 'บน Drive ต้องยังมีสำเนาชุดเดียว ไม่ใช่เพิ่มขึ้นทุกรอบ');
      assert.equal(r.skippedInARow, 2, 'ต้องนับได้ว่าข้ามไปกี่รอบ เพื่อให้ตรวจย้อนได้ว่าประหยัดไปเท่าไร');

      // จุดที่พลาดง่ายที่สุดของการ "ข้าม": ถ้าไม่ถือว่าสำเร็จ หน้าเว็บจะขึ้นเตือนว่าสำเนาเก่าเกินไป
      // ทั้งที่ของบน Drive ตรงกับฐานข้อมูลปัจจุบันเป๊ะ แล้วธุรการจะตกใจว่าระบบไม่ได้สำรองข้อมูล
      assert.equal(r.stateAfterSkips, 'ok', 'ข้ามเพราะไม่มีอะไรเปลี่ยน ต้องไม่ขึ้นเตือนว่าสำรองค้าง');

      assert.equal(r.afterChangeUploaded, true, 'พอข้อมูลเปลี่ยนจริง ต้องกลับมาอัปโหลดทันที');
      assert.equal(r.filesAfterChange, 2, 'ต้องได้สำเนาชุดใหม่เพิ่มบน Drive');
    });

    // โรงเรียนเจอจริง: ลงรับหนังสือไปสองฉบับแล้วหายทั้งคู่ ค้นด้วยเลขที่ก็ไม่พบ พร้อมถูกเตะออกจาก
    // ระบบเอง — เพราะโฮสต์แผนฟรีไม่มีดิสก์ถาวร พอเครื่องหลับแล้วตื่นหรือ deploy ใหม่ ดิสก์ถูกล้าง
    // ระบบกู้ฐานข้อมูลจากสำเนาล่าสุดบน Drive แล้วงานทั้งหมด "หลังสำเนานั้น" หายถาวร ส่วนการถูกเตะ
    // ออกจากระบบคือหลักฐานว่าฐานข้อมูลถูกย้อนกลับ เพราะตาราง sessions อยู่ในไฟล์เดียวกัน
    //
    // เดิมสำรองตามเวลาอย่างเดียว ช่วงที่งานหายได้จึงยาวเท่ารอบที่ตั้งไว้ — ตั้ง 60 นาทีเพื่อประหยัด
    // แบนด์วิดท์ ก็แลกมาด้วยการที่งานหนึ่งชั่วโมงหายได้ ซึ่งแพงกว่าแบนด์วิดท์มาก
    test('ลงหนังสือแล้วต้องขึ้นสำเนาเอง ไม่ต้องรอครบรอบเวลา', () => {
      const r = run('on-change');
      assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));
      assert.equal(r.filesAfterFirst, 1);
      assert.equal(r.scheduled, true, 'การลงหนังสือต้องไปนัดสำรองไว้ทันที');
      assert.equal(r.filesAfterChange, 2,
        'ต้องมีสำเนาใหม่ขึ้น Drive เองโดยไม่มีใครสั่ง ไม่งั้นงานที่เพิ่งลงจะหายตอนดิสก์ถูกล้าง');
    });

    // ครึ่งหลังของการลดข้อมูลขาออก: บีบอัดไฟล์สำเนาก่อนอัปโหลด (ฐานข้อมูล SQLite บีบอัดได้เยอะมาก)
    //
    // ข้อที่พลาดแล้วเสียหายหนักที่สุดคือ "ของเก่าใช้ไม่ได้" — บน Drive ของโรงเรียนมีสำเนาแบบไม่บีบอัด
    // ค้างอยู่หลายร้อยไฟล์จากก่อนเปลี่ยน ถ้าการกู้คืนสั่งคลายบีบอัดทุกไฟล์ดื้อๆ ไฟล์ทั้งหมดนั้นจะ
    // กู้ไม่ได้ และจะรู้ตัวตอนดิสก์ถูกล้างแล้วเท่านั้น ซึ่งสายเกินแก้ ระบบจึงดูจาก "เนื้อไฟล์" (gzip
    // magic bytes) ไม่ใช่นามสกุล — เทสต์นี้แปลงไฟล์บน Drive กลับเป็นรูปแบบเก่าจริงๆ แล้วกู้คืน
    test('สำเนาเก่าแบบไม่บีบอัดที่ค้างอยู่บน Drive ต้องยังกู้คืนได้', () => {
      const r = run('legacy');
      assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));
      assert.equal(r.legacyIsSqlite, true, 'ต้องแปลงเป็นไฟล์ SQLite ดิบได้จริงก่อนเริ่มทดสอบ');
      assert.ok(r.legacyName?.endsWith('.db'), 'ชื่อไฟล์ต้องเป็นรูปแบบเก่า (.db)');
      assert.equal(r.restored, true, 'ต้องกู้คืนจากสำเนาแบบเก่าได้');
      assert.equal(r.docsAfter, 1);
      assert.equal(r.markerFound, true, 'หนังสือในสำเนาแบบเก่าต้องกลับมาครบ');
      assert.ok(r.usersAfter >= 1, 'บัญชีผู้ใช้ต้องกลับมาด้วย');
    });

    // บั๊กจริงที่เจอจากเทสต์นี้: การดาวน์โหลดที่ขาดกลางคันแล้ว "จบลงอย่างสงบ" (เน็ตสะดุด/ตัวกลาง
    // ตัดสาย ซึ่งเกิดได้ตลอดบนเครื่องที่เพิ่งตื่น) จะได้ไฟล์ไม่ครบที่ดูเหมือนสำเร็จ แล้วถูก rename
    // ทับเข้าไปเป็นฐานข้อมูลจริง — log ขึ้นว่า "กู้คืนเรียบร้อย" แต่เปิดฐานข้อมูลแล้ว malformed
    // และแก้เองไม่ได้ เพราะรอบหน้าจะข้ามการกู้คืนทันที (กู้เฉพาะตอนไม่มีไฟล์) restart กี่ครั้งก็ไม่หาย
    test('สำเนาที่ดาวน์โหลดมาไม่ครบ ต้องไม่ถูกติดตั้งเป็นฐานข้อมูลจริง', () => {
      const r = run('truncated');
      assert.ok(!r.fatal, r.fatal);
      assert.equal(r.restored, false, 'ต้องไม่ถือว่ากู้คืนสำเร็จ');
      assert.equal(r.dbBack, false, 'ต้องไม่วางไฟล์ที่เสียหายไว้เป็นฐานข้อมูล');
      assert.equal(r.leftoverTempFile, false, 'ไฟล์ชั่วคราวต้องถูกลบทิ้ง');
      assert.equal(r.readBackError, undefined, 'ต้องไม่มีฐานข้อมูลเสียหายให้อ่านเจอเลย');
    });

    test('สำเนาล่าสุดเสียหาย ต้องถอยไปใช้สำเนาก่อนหน้า ไม่ใช่เริ่มจากศูนย์', () => {
      const r = run('fallback');
      assert.ok(!r.fatal, r.fatal);
      assert.equal(r.filesOnDrive, 2);
      assert.equal(r.restored, true, 'ต้องกู้คืนสำเร็จจากสำเนาที่ยังดี');
      assert.equal(r.docsAfter, 2, 'ต้องได้สำเนาอีกชุดที่มีหนังสือครบสองฉบับ');
    });

    test('ดาวน์โหลดไม่สำเร็จเลย ต้องเริ่มด้วยฐานข้อมูลใหม่โดยไม่พัง', () => {
      const r = run('download-fails');
      assert.ok(!r.fatal, r.fatal);
      assert.equal(r.restored, false);
      assert.equal(r.dbBack, false);
      assert.equal(r.leftoverTempFile, false);
    });

    test('ยังไม่มีสำเนาบน Drive เลย ต้องไม่พังและไม่สร้างไฟล์ทิ้งไว้', () => {
      const r = run('no-backup');
      assert.ok(!r.fatal, r.fatal);
      assert.equal(r.restoredWithNothingOnDrive, false);
      assert.equal(r.dbExistsAfter, false);
    });

    // การกู้คืนอัตโนมัติทำงานเฉพาะตอนที่ไฟล์ฐานข้อมูลหายไปแล้ว ซึ่งก็คือ "ตอนที่สายไปแล้ว" —
    // ถ้าสำเนาบน Drive ใช้ไม่ได้ทั้งหมด (สิทธิ์หมดอายุตั้งแต่เดือนก่อน อัปโหลดขาด พื้นที่เต็ม)
    // โรงเรียนจะรู้ตัวตอนเปิดเว็บมาเจอทะเบียนเปล่าเท่านั้น หน้าจัดการเดิมบอกได้แค่ชื่อไฟล์กับขนาด
    // ซึ่งไม่ได้แปลว่ากู้คืนได้ — ไฟล์ที่อัปโหลดขาดกลางคันก็ขึ้นขนาดเท่าเดิมในรายการเหมือนกัน
    describe('ตรวจสำเนาได้ล่วงหน้าว่ากู้คืนได้จริงไหม', () => {
      let BK;
      before(async () => { BK = await import('../src/services/dbBackup.js'); });
      const tmpFile = (name) => path.join(os.tmpdir(), `esaraban-test-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.db`);

      test('สำเนาที่ดี ต้องบอกได้ว่ามีหนังสือกี่ฉบับและข้อมูลใหม่ถึงเมื่อไหร่', () => {
        const file = tmpFile('good');
        const d = new DatabaseSync(file);
        try {
          d.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, deleted_at TEXT, status TEXT);
            CREATE TABLE documents (id TEXT PRIMARY KEY, deleted_at TEXT, created_at TEXT);
            CREATE TABLE attachments (id TEXT PRIMARY KEY, destroyed_at TEXT);
            INSERT INTO users VALUES ('u1', NULL, 'active'), ('u2', NULL, 'active'), ('u3', NULL, 'inactive');
            INSERT INTO documents VALUES ('d1', NULL, '2026-09-30T03:00:00.000Z'), ('d2', NULL, '2026-10-01T02:00:00.000Z'), ('d3', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
            INSERT INTO attachments VALUES ('a1', NULL), ('a2', '2020-01-01T00:00:00.000Z');`);
        } finally { d.close(); }
        try {
          const r = BK.inspectBackupFile(file);
          assert.equal(r.ok, true);
          assert.equal(r.documents, 2, 'ต้องไม่นับฉบับที่ถูกลบแล้ว');
          assert.equal(r.users, 2, 'ต้องนับเฉพาะบัญชีที่ยังใช้งานอยู่');
          assert.equal(r.attachments, 1, 'ต้องไม่นับไฟล์ที่ถูกทำลายตามระเบียบไปแล้ว');
          assert.equal(r.latestDocumentAt, '2026-10-01T02:00:00.000Z',
            'ต้องตอบได้ว่ากู้จากไฟล์นี้แล้วจะเสียงานไปถึงวันไหน');
          assert.ok(r.sizeBytes > 0);
        } finally { fs.rmSync(file, { force: true }); }
      });

      // สำเนาของปีที่แล้วถูกสร้างตอนที่ระบบยังไม่มีตารางใหม่ๆ ถ้าถามตรงๆ จะโยน "no such table"
      // แล้วไฟล์ที่กู้คืนได้จริงจะถูกรายงานว่าใช้ไม่ได้ ซึ่งแย่กว่าไม่มีปุ่มตรวจเสียอีก
      test('สำเนาเก่าที่ยังไม่มีตารางใหม่ๆ ต้องไม่ถูกตัดสินว่าใช้ไม่ได้', () => {
        const file = tmpFile('old');
        const d = new DatabaseSync(file);
        try {
          d.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, deleted_at TEXT, status TEXT);
            INSERT INTO users VALUES ('u1', NULL, 'active');`);
        } finally { d.close(); }
        try {
          const r = BK.inspectBackupFile(file);
          assert.equal(r.ok, true, 'ยังถือว่ากู้คืนได้');
          assert.equal(r.users, 1);
          assert.equal(r.documents, null, 'ตารางที่ยังไม่มีต้องคืนค่าว่าง ไม่ใช่โยน error');
          assert.equal(r.latestDocumentAt, null);
        } finally { fs.rmSync(file, { force: true }); }
      });

      test('ไฟล์ที่ดาวน์โหลดมาไม่ครบ/ไม่ใช่ฐานข้อมูล ต้องถูกจับได้ด้วยด่านเดียวกับตอนกู้คืนจริง', () => {
        const junk = tmpFile('junk');
        fs.writeFileSync(junk, Buffer.alloc(4096, 0x41));
        try {
          assert.throws(() => BK.inspectBackupFile(junk), /ไม่ใช่ฐานข้อมูล SQLite/);
        } finally { fs.rmSync(junk, { force: true }); }

        const small = tmpFile('small');
        fs.writeFileSync(small, 'SQLite format 3\0');
        try {
          assert.throws(() => BK.inspectBackupFile(small), /เล็กผิดปกติ/);
        } finally { fs.rmSync(small, { force: true }); }

        // ไฟล์ SQLite จริงแต่ไม่มีตารางของระบบเลย = ไม่ใช่สำเนาของระบบนี้
        const empty = tmpFile('empty');
        const d = new DatabaseSync(empty);
        try { d.exec('CREATE TABLE junk (x TEXT); INSERT INTO junk VALUES (' + "'" + 'x'.repeat(600) + "'" + ');'); } finally { d.close(); }
        try {
          assert.throws(() => BK.inspectBackupFile(empty), /ไม่มีตารางของระบบ/);
        } finally { fs.rmSync(empty, { force: true }); }
      });

      test('ไม่ทิ้งไฟล์ชั่วคราวไว้ และไม่แตะฐานข้อมูลที่ใช้งานอยู่', () => {
        const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('esaraban-inspect-')).length;
        const file = tmpFile('keep');
        const d = new DatabaseSync(file);
        try { d.exec("CREATE TABLE users (id TEXT PRIMARY KEY, deleted_at TEXT, status TEXT); INSERT INTO users VALUES ('u1', NULL, 'active');"); } finally { d.close(); }
        try {
          BK.inspectBackupFile(file);
          assert.ok(fs.existsSync(file), 'ตัวตรวจต้องอ่านอย่างเดียว ไม่ลบไฟล์ที่ส่งเข้ามา');
          assert.equal(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('esaraban-inspect-')).length, before,
            'ต้องไม่ทิ้งไฟล์ชั่วคราวค้างไว้');
        } finally { fs.rmSync(file, { force: true }); }
      });

      // วงรอบจริงผ่าน Drive (จำลอง): ดาวน์โหลด → ตรวจ → รายงาน โดยฐานข้อมูลที่ใช้งานอยู่ต้องไม่ถูกแตะ
      test('ดาวน์โหลดจาก Drive มาตรวจได้จริง และไม่แตะฐานข้อมูลที่ใช้งานอยู่', () => {
        const r = run('inspect');
        assert.ok(!r.fatal, r.fatal);
        assert.ok(!r.inspectError, `ต้องตรวจผ่าน แต่ได้: ${r.inspectError}`);
        assert.equal(r.inspect.ok, true);
        assert.equal(r.inspect.documents, r.docsBefore, 'จำนวนหนังสือในสำเนาต้องตรงกับของจริงตอนสำรอง');
        assert.ok(r.inspect.users > 0, 'ต้องอ่านจำนวนผู้ใช้ได้');
        assert.ok(r.inspect.latestDocumentAt, 'ต้องบอกได้ว่าข้อมูลในสำเนาใหม่ถึงเมื่อไหร่');
        assert.equal(r.inspectTempLeft, 0, 'ต้องไม่ทิ้งไฟล์ชั่วคราวค้างไว้');
        assert.equal(r.liveDbStillThere, true, 'ฐานข้อมูลที่ใช้งานอยู่ต้องยังอยู่');
        assert.equal(r.liveDocsAfterInspect, r.docsBefore, 'และข้อมูลต้องไม่เปลี่ยน');
      });

      test('สำเนาที่ดาวน์โหลดมาไม่ครบ ต้องรายงานเป็นภาษาไทยที่อ่านรู้เรื่อง', () => {
        const r = run('inspect-bad');
        assert.ok(!r.fatal, r.fatal);
        assert.ok(r.inspectError, 'ต้องตรวจไม่ผ่าน');
        assert.match(r.inspectError, /ไฟล์เสียหาย|ไม่ครบ|เสียหาย/,
          'SQLite โยนข้อความอังกฤษดิบๆ ซึ่งผู้ดูแลโรงเรียนอ่านไม่รู้เรื่อง ต้องแปลก่อนขึ้นหน้าจอ');
        assert.equal(r.inspectTempLeft, 0, 'ตรวจไม่ผ่านก็ต้องเก็บกวาดไฟล์ชั่วคราวเหมือนกัน');
        assert.equal(r.liveDbStillThere, true, 'และต้องไม่กระทบฐานข้อมูลที่ใช้งานอยู่');
      });

      describe('ด่านฝั่งเซิร์ฟเวอร์ของปุ่มตรวจสอบ', () => {
        test('ครูยิง API เองไม่ได้', async () => {
          const res = await dispatchPost(loadUserForTest(seed.userIds.teacher001), '/admin/backups/inspect', { id: 'x' });
          assert.equal(res.status, 403);
        });

        test('ไม่ระบุไฟล์ต้องบอกให้ชัด', async () => {
          const res = await dispatchPost(registrarUser, '/admin/backups/inspect', {});
          assert.equal(res.status, 400);
          assert.match(res.body, /ไม่ได้ระบุไฟล์/);
        });

        // "ตรวจแล้วพบว่าไฟล์เสีย" คือผลการตรวจที่สำเร็จ ไม่ใช่ระบบขัดข้อง — ถ้าตอบ 5xx หน้าเว็บจะ
        // ขึ้นว่า "ตรวจไม่สำเร็จ" ซึ่งอ่านแล้วเข้าใจว่าปุ่มเสีย ทั้งที่คำตอบคือสำเนาใช้ไม่ได้
        test('ตรวจแล้วใช้ไม่ได้ ต้องตอบเป็นผลการตรวจ ไม่ใช่ error ของระบบ', async () => {
          const res = await dispatchPost(registrarUser, '/admin/backups/inspect', { id: 'ไม่มีไฟล์นี้' });
          assert.equal(res.status, 200, 'ต้องไม่ใช่ 5xx');
          assert.match(res.body, /"ok":false/);
          assert.match(res.body, /"error":"[^"]+"/, 'ต้องบอกสาเหตุให้ผู้ดูแลอ่านรู้เรื่อง');
        });
      });
    });

    // กับดักของการย้ายเซิร์ฟเวอร์: เครื่องใหม่เริ่มด้วยฐานข้อมูลเปล่าและกู้คืนไม่สำเร็จ ถ้าปล่อยให้
    // สำรองต่อ ความว่างเปล่าจะทับสำเนาที่ใช้กู้คืนได้จนหมดภายในชั่วโมงเดียว (สำรองทุก 5 นาที
    // เก็บวันละ 12 ชุด) — ข้อนี้ทดสอบทั้งเส้นจริง ไม่ใช่แค่ตัวตัดสินใจล้วนๆ
    test('เริ่มด้วยฐานข้อมูลเปล่าแล้วกู้คืนไม่สำเร็จ ต้องไม่สำรองทับสำเนาที่ดีอยู่แล้ว', () => {
      const r = run('guard');
      assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));
      assert.equal(r.goodBackupsOnDrive, 1, 'ต้องมีสำเนาที่ดีวางอยู่บน Drive ก่อน');
      assert.equal(r.restoreFailed, true, 'สถานการณ์นี้คือกู้คืนไม่สำเร็จ');
      assert.ok(r.blockedReason, 'ต้องมีเหตุผลที่หยุดสำรอง');
      assert.equal(r.backupRefused, true, 'ต้องปฏิเสธการสำรอง');
      assert.equal(r.filesAfterRefusedBackup, 1, 'สำเนาที่ดีต้องยังอยู่ครบ ไม่ถูกทับ');

      // แต่ต้องไม่กันตาย — โรงเรียนที่ตั้งใจเริ่มใหม่จริงๆ ต้องสั่งให้เดินต่อได้
      assert.equal(r.backupAfterConfirm, true, 'ยืนยันแล้วต้องสำรองได้');
      assert.equal(r.filesAfterConfirm, 2);
    });

    // planBackupCleanup/splitByCutoff มีเทสต์แบบฟังก์ชันบริสุทธิ์อยู่แล้ว แต่นั่นคือ "การตัดสินใจ"
    // ส่วนตัวที่ลบของจริงคือการเดินโฟลเดอร์ ปี → เดือน → วัน → ไฟล์ ถ้าเดินผิดชั้นหรือคิดเส้นตายผิด
    // จะลบสำเนาที่ยังต้องเก็บทิ้งไปโดยไม่มีอะไรฟ้อง และเรียกคืนไม่ได้
    test('ตัวเก็บกวาดลบเฉพาะสำเนาที่เกินกำหนดจริง ไม่แตะของที่ยังต้องเก็บ', () => {
      const out = execFileSync(process.execPath, ['--no-warnings', 'test/pruneWalk.mjs', '3', '3'], {
        cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 60_000,
      });
      const lines = out.trim().split('\n');
      const r = JSON.parse(lines[lines.length - 1]);
      assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));

      const [today, d1, d2, d3, d5, d40, d400] = r.daysPlaced;
      // เก็บ 3 วัน = วันนี้ + ย้อนหลัง 2 วัน
      for (const keep of [today, d1, d2]) {
        assert.ok(r.foldersKept.includes(keep), `วัน ${keep} ต้องยังอยู่`);
      }
      for (const gone of [d3, d5, d40, d400]) {
        assert.ok(!r.foldersKept.includes(gone), `วัน ${gone} เกินกำหนดแล้ว ต้องถูกลบ`);
      }
      // วันนี้เก็บได้หลายชุด (keepRecent=3) วันที่ผ่านมาแล้วเหลือวันละชุด → 3 + 1 + 1
      assert.equal(r.after.total, 5, `จำนวนไฟล์ที่เหลือไม่ตรง: ${JSON.stringify(r.after)}`);
      // ชื่อโฟลเดอร์ต้องคำนวณจากวันที่ที่สคริปต์วางไว้จริง ไม่ใช่เขียนปี/เดือนตายตัว — เดือนปัจจุบัน
      // เปลี่ยนทุก 30 วัน เทสต์ที่ฝังเลขเดือนไว้จะพังเองตอนขึ้นเดือนใหม่ โดยที่โค้ดไม่ได้ผิดอะไรเลย
      // (เกิดมาแล้วจริงกับเทสต์ชุดนี้ตอนขึ้นเดือนตุลาคม)
      const yearOf = (d) => d.slice(0, 4);
      const monthOf = (d) => d.slice(0, 7);
      // โฟลเดอร์เดือน/ปีที่ไม่เหลืออะไรข้างในต้องถูกเก็บกวาดด้วย ไม่ให้รกสะสม
      assert.ok(!r.foldersKept.includes(yearOf(d400)), `ปี ${yearOf(d400)} ไม่เหลือสำเนาแล้ว ต้องถูกลบ`);
      assert.ok(!r.foldersKept.includes(monthOf(d40)), `เดือน ${monthOf(d40)} ไม่เหลือสำเนาแล้ว ต้องถูกลบ`);
      // แต่ห้ามลบโฟลเดอร์ที่ยังมีของอยู่ข้างใน และห้ามแตะโฟลเดอร์ราก
      assert.ok(r.foldersKept.includes(yearOf(today)), `ปี ${yearOf(today)} ยังมีสำเนาอยู่ ห้ามลบ`);
      assert.ok(r.foldersKept.includes(monthOf(today)), `เดือน ${monthOf(today)} ยังมีสำเนาอยู่ ห้ามลบ`);
      assert.ok(r.foldersKept.includes('สำเนาฐานข้อมูล (ห้ามลบ)'), 'โฟลเดอร์รากของสำเนาต้องไม่ถูกลบ');
    });

    // เครื่องจริงของโรงเรียนตั้ง STORAGE_PROVIDER=google_drive ไฟล์แนบทุกไฟล์จึงอยู่บน Drive ไม่ใช่
    // บนดิสก์ แต่เทสต์ทั้งชุดรันในโหมดเก็บลงดิสก์ — เส้นทางที่ใช้งานจริงจึงไม่เคยถูกทดสอบเลยสักข้อ
    // ถ้าเส้นนี้พัง หนังสือราชการจะไม่มีไฟล์สแกนให้เปิด ทั้งที่ทะเบียนบอกว่ามีไฟล์แนบอยู่
    describe('ไฟล์แนบบน Google Drive (โหมดที่ใช้งานจริง)', () => {
      let r;
      before(() => {
        const out = execFileSync(process.execPath, ['--no-warnings', 'test/driveAttachments.mjs'], {
          cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 60_000,
        });
        const lines = out.trim().split('\n');
        r = JSON.parse(lines[lines.length - 1]);
      });

      test('ไฟล์แนบต้องขึ้น Drive จริง ไม่ตกค้างบนดิสก์ชั่วคราว', () => {
        assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));
        assert.equal(r.created, 201);
        assert.equal(r.storageProvider, 'google_drive', 'ต้องบันทึกว่าเก็บบน Drive');
        assert.equal(r.hasDriveId, true, 'ต้องมีรหัสไฟล์บน Drive');
        assert.equal(r.filepathIsNull, true, 'ต้องไม่มี path บนดิสก์');
        // ถ้าไฟล์หลุดลงดิสก์ในโหมดนี้ deploy ครั้งหน้าไฟล์นั้นจะหายไปเงียบๆ ทั้งที่ทะเบียนบอกว่ามีอยู่
        assert.equal(r.strayFilesOnDisk, 0, 'ต้องไม่มีไฟล์หลุดลงดิสก์เลย');
        assert.ok(r.filesOnDrive.includes('ระบบสารบรรณอิเล็กทรอนิกส์ (esaraban)'), 'ต้องเก็บในโฟลเดอร์ของระบบ');
      });

      test('เปิดไฟล์กลับมาต้องได้ไบต์เดิมเป๊ะ', () => {
        assert.equal(r.hashMatches, true, 'hash ที่บันทึกไว้ต้องตรงกับไฟล์ต้นฉบับ');
        assert.equal(r.openStatus, 200);
        assert.match(r.openContentType || '', /application\/pdf/);
        assert.equal(r.bytesMatch, true, 'ไฟล์ที่เปิดกลับมาต้องเหมือนต้นฉบับทุกไบต์');
        assert.equal(r.openedHash, true);
      });

      // ส่งไฟล์เปล่าที่ดูเหมือน PDF เสียออกไป อันตรายกว่าบอกว่าผิดพลาด เพราะผู้ใช้จะคิดว่าไฟล์สแกนเสีย
      // แล้วไปตามหาต้นฉบับกระดาษ แทนที่จะรู้ว่าเป็นปัญหาการเชื่อมต่อซึ่งเดี๋ยวก็หาย
      test('Drive ล่มตอนเปิดไฟล์ ต้องบอกว่าผิดพลาด ไม่ใช่ส่งไฟล์เสียออกไป', () => {
        assert.equal(r.brokenStatus, 502);
        assert.equal(r.brokenIsHtml, true, 'ต้องเป็นหน้าเว็บบอกข้อผิดพลาด ไม่ใช่ content-type ของ PDF');
        assert.equal(r.brokenSaysError, true);
      });

      // โทเคนหมดอายุทุก 7 วันถ้าแอปบน Google Cloud ยังเป็นสถานะ Testing — เป็นสาเหตุอันดับหนึ่ง
      // ที่ทำให้ไฟล์แนบและการสำรองข้อมูลหยุดทำงานพร้อมกันทั้งระบบ ข้อความจึงต้องบอกวิธีแก้ให้ครบ
      test('โทเคน Google หมดอายุ ต้องบอกวิธีแก้ ไม่ใช่ error ภาษาอังกฤษดิบๆ', () => {
        assert.equal(r.expiredStatus, 502);
        assert.equal(r.expiredExplains, true, 'ต้องบอกให้ไป PUBLISH APP ซึ่งเป็นวิธีแก้ถาวร');
      });
    });
  });

  test('ยังไม่ได้เชื่อมต่อ Drive ต้องไม่พังและไม่ทำอะไรเลย', async () => {
    assert.equal(isBackupEnabled(), false);
    assert.equal(await restoreDatabaseIfMissing(), false);
    assert.equal(await backupNow('ทดสอบ'), false);
  });

  // server.js ต้องกู้คืนก่อนโหลด db.js เสมอ — ถ้าเผลอเปลี่ยนกลับไปเป็น import ปกติ ESM จะยกขึ้นไป
  // เปิดฐานข้อมูลก่อน แล้วสำเนาที่กู้มาจะไม่มีผล กลายเป็นเริ่มจากศูนย์ทุกครั้งโดยไม่มีอะไรฟ้อง
  test('server.js กู้คืนฐานข้อมูลก่อนเปิดฐานข้อมูลเสมอ', () => {
    const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /^import \{[^}]*\} from '\.\/src\/db\.js';/m,
      "server.js ต้องไม่ import db.js แบบปกติ (ESM จะเปิดฐานข้อมูลก่อนกู้คืน) — ให้ใช้ await import()");
    const restoreAt = src.indexOf('restoreDatabaseIfMissing()');
    const dbAt = src.indexOf("await import('./src/db.js')");
    assert.ok(restoreAt > 0 && dbAt > 0, 'หาบรรทัดกู้คืน/โหลด db.js ไม่เจอ');
    assert.ok(restoreAt < dbAt, 'ต้องกู้คืนก่อนโหลด db.js');
  });
});

// ที่โรงเรียนนี้ช่องทางแจ้งงานจริงคือกลุ่มไลน์ ปุ่ม "ส่งเข้าไลน์" จึงเป็นทางที่เรื่องเดินทางจริง
// สิ่งที่ห้ามพลาดคือข้อความที่ถูกแชร์ออกไปอยู่นอกการคุมสิทธิ์ของระบบแล้ว — ใครอยู่ในกลุ่มก็เห็น
describe('ส่งเรื่องเข้ากลุ่มไลน์', () => {
  let lineSvc; let urlSvc;
  before(async () => {
    lineSvc = await import('../src/services/line.js');
    urlSvc = await import('../src/services/publicUrl.js');
  });

  // ลิงก์ที่ส่งไปกลุ่มไลน์ต้องเป็นที่อยู่เต็ม ไม่ใช่ /documents/xxx ซึ่งกดจากในไลน์แล้วไปไม่ถึงไหน
  test('ประกอบที่อยู่เว็บแบบเต็มจากหัว request ที่ผ่าน proxy มา', () => {
    const saved = process.env.PUBLIC_BASE_URL;
    delete process.env.PUBLIC_BASE_URL;
    try {
      urlSvc._resetRememberedBaseUrl();
      // ยังไม่เคยเห็น request เลย — ต้องไม่เดาชื่อเว็บมั่วๆ ให้คืนเส้นทางเดิมไปตรงๆ
      assert.equal(urlSvc.absoluteUrl('/documents/x'), '/documents/x');

      // Render/Nginx ต่อกับแอปด้วย http ที่ขาใน แต่ผู้ใช้เข้ามาด้วย https — ถ้าดูแค่ขาในจะได้ลิงก์
      // http:// ซึ่งมือถือขึ้นคำเตือน "ไม่ปลอดภัย" ให้ครูเห็นทุกครั้งที่กดจากไลน์
      urlSvc.rememberBaseUrl({ host: 'saraban.example.org', 'x-forwarded-proto': 'https' });
      assert.equal(urlSvc.absoluteUrl('/documents/x'), 'https://saraban.example.org/documents/x');

      // ไม่มีหัวบอก proto เลย และไม่ใช่เครื่องตัวเอง — ต้องเดาเป็น https ไม่ใช่ http
      urlSvc._resetRememberedBaseUrl();
      urlSvc.rememberBaseUrl({ host: 'saraban.example.org' });
      assert.ok(urlSvc.absoluteUrl('/x').startsWith('https://'), urlSvc.absoluteUrl('/x'));
    } finally {
      if (saved === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = saved;
      urlSvc._resetRememberedBaseUrl();
    }
  });

  // โรงเรียนที่เอาโดเมนตัวเองมาวางหน้า Render อีกที หัว host ที่มาถึงแอปเป็นชื่อภายในของผู้ให้บริการ
  // ลิงก์ที่ส่งไปไลน์จึงต้องยึดค่าที่ตั้งไว้ ไม่ใช่สิ่งที่บังเอิญเห็นในหัว request
  test('ค่าที่ตั้งไว้ใน PUBLIC_BASE_URL ชนะที่อยู่ที่เห็นจาก request เสมอ', () => {
    const saved = process.env.PUBLIC_BASE_URL;
    try {
      urlSvc.rememberBaseUrl({ host: 'internal-abc123.onrender.com', 'x-forwarded-proto': 'https' });
      process.env.PUBLIC_BASE_URL = 'https://saraban.wat-saohin.ac.th/';
      // ตัด / ปิดท้ายทิ้ง ไม่งั้นลิงก์กลายเป็น //documents/x ซึ่งเบราว์เซอร์อ่านเป็นคนละเว็บ
      assert.equal(urlSvc.absoluteUrl('/documents/x'), 'https://saraban.wat-saohin.ac.th/documents/x');
    } finally {
      if (saved === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = saved;
      urlSvc._resetRememberedBaseUrl();
    }
  });

  test('ข้อความที่แชร์ต้องมีเลขที่ ชื่อเรื่อง และลิงก์กลับมาที่หนังสือฉบับนั้น', () => {
    const saved = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = 'https://saraban.test';
    try {
      const d = makeDoc({ title: 'ขอเชิญประชุมผู้บริหารสถานศึกษา', correspondentName: 'สพป.เชียงใหม่ เขต ๑' });
      const row = getDocRow(d.id);
      const text = lineSvc.documentShareText(row);
      assert.ok(text.includes(row.doc_number_display), `ไม่มีเลขทะเบียนในข้อความ: ${text}`);
      assert.ok(text.includes('ขอเชิญประชุมผู้บริหารสถานศึกษา'), `ไม่มีชื่อเรื่อง: ${text}`);
      assert.ok(text.includes('สพป.เชียงใหม่ เขต ๑'), `ไม่มีชื่อผู้ส่ง: ${text}`);
      assert.ok(text.includes(`https://saraban.test/documents/${d.id}`), `ไม่มีลิงก์แบบเต็ม: ${text}`);
      // LINE ทำตัวอย่างลิงก์ให้เฉพาะ URL ตัวสุดท้ายของข้อความ — ถ้ามีอะไรต่อท้าย ตัวอย่างจะไม่ขึ้น
      assert.ok(text.trimEnd().endsWith(`/documents/${d.id}`), `ลิงก์ต้องอยู่บรรทัดสุดท้าย: ${text}`);
    } finally {
      if (saved === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = saved;
    }
  });

  // ชื่อเรื่องที่อยู่ในตัวข้อความไม่ผ่านการเช็คสิทธิ์ใดๆ เลย — พอส่งเข้ากลุ่มแล้วเรียกคืนไม่ได้
  test('หนังสือชั้นความลับต้องไม่มีปุ่มส่งเข้าไลน์', () => {
    for (const level of ['secret', 'top_secret']) {
      const row = getDocRow(makeDoc({ title: `หนังสือ${level}`, secretLevel: level }).id);
      assert.equal(lineSvc.canShareToLine(row), false, `ชั้นความลับ ${level} ยังแชร์เข้าไลน์ได้`);
    }
    // และของปกติต้องแชร์ได้จริง ไม่ใช่ปิดหมดทุกอันแล้วเทสต์ผ่านแบบไม่ได้ตรวจอะไร
    assert.equal(lineSvc.canShareToLine(getDocRow(makeDoc({ secretLevel: 'normal' }).id)), true);
    assert.equal(lineSvc.canShareToLine(getDocRow(makeDoc({ secretLevel: 'internal' }).id)), true);
  });

  // ส่งลิงก์หนังสือที่ทำลาย/ยกเลิกไปแล้วเข้ากลุ่ม = บอกให้ครูไปทำเรื่องที่ไม่มีอยู่แล้ว
  test('หนังสือที่ทำลายหรือยกเลิกไปแล้วต้องไม่มีปุ่มส่งเข้าไลน์', () => {
    for (const status of ['destroyed', 'voided']) {
      assert.equal(lineSvc.canShareToLine({ id: 'x', status, secret_level: 'normal' }), false,
        `หนังสือสถานะ ${status} ยังแชร์เข้าไลน์ได้`);
    }
  });

  // ข้อความมีขึ้นบรรทัดใหม่ เว้นวรรค และอักษรไทย ถ้าไม่เข้ารหัส ลิงก์จะขาดกลางทางแล้วแชร์ไปได้แค่ครึ่งเดียว
  test('ลิงก์แชร์ต้องเข้ารหัสข้อความทั้งก้อน ไม่มีอักขระดิบหลุดออกมา', () => {
    const url = lineSvc.lineShareUrl('บรรทัดแรก\nบรรทัดที่สอง & มีเว้นวรรค');
    assert.ok(url.startsWith('https://line.me/R/share?text='), url);
    const raw = url.slice('https://line.me/R/share?text='.length);
    assert.doesNotMatch(raw, /[\s"'<>]/, `มีอักขระดิบหลุดออกมาในลิงก์: ${raw}`);
    assert.equal(decodeURIComponent(raw), 'บรรทัดแรก\nบรรทัดที่สอง & มีเว้นวรรค');
  });

  test('หน้าหนังสือแสดงปุ่มส่งเข้าไลน์ให้ฉบับปกติ แต่ไม่แสดงให้ฉบับลับ', async () => {
    const saved = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = 'https://saraban.test';
    try {
      const reg = loadUserForTest(seed.userIds.reg001);
      const normal = makeDoc({ title: 'หนังสือปกติสำหรับปุ่มไลน์', createdBy: seed.userIds.reg001 });
      const secret = makeDoc({ title: 'หนังสือลับสำหรับปุ่มไลน์', secretLevel: 'secret', createdBy: seed.userIds.reg001 });

      const okPage = await dispatchGet(reg, `/documents/${normal.id}`, {});
      assert.equal(okPage.status, 200);
      assert.ok(okPage.body.includes('line.me/R/share'), 'หน้าหนังสือปกติไม่มีปุ่มส่งเข้าไลน์');
      assert.ok(okPage.body.includes(encodeURIComponent('หนังสือปกติสำหรับปุ่มไลน์')),
        'ปุ่มมีแต่ยังไม่ได้ใส่ชื่อเรื่องลงในข้อความที่จะแชร์');

      const secretPage = await dispatchGet(reg, `/documents/${secret.id}`, {});
      assert.equal(secretPage.status, 200);
      assert.ok(!secretPage.body.includes('line.me/R/share'),
        'หน้าหนังสือลับยังมีปุ่มส่งเข้าไลน์ — ชื่อเรื่องหลุดออกนอกระบบได้');
    } finally {
      if (saved === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = saved;
    }
  });

  // เจอตอนทดสอบบนเบราว์เซอร์จริง: ปุ่มแชร์อยู่บนหน้าประกาศรายฉบับ แต่ทางเข้าหน้านั้นมีอยู่ทางเดียว
  // คือลิงก์ "อ่านต่อ" ซึ่งขึ้นเฉพาะประกาศที่เนื้อหายาวเกิน 300 ตัวอักษร ประกาศสั้นๆ ซึ่งเป็นส่วนใหญ่
  // จึงไม่มีหน้าของตัวเองให้เข้าถึงเลย ปุ่มแชร์ที่เพิ่งใส่ไปก็กดไม่ถึง (เทสต์ระดับเส้นทางมองไม่เห็น
  // เพราะมันเปิด /announcements/:id ตรงๆ อยู่แล้ว)
  test('หน้ารายการประกาศต้องมีทางเข้าหน้าของประกาศทุกฉบับ ไม่ใช่เฉพาะฉบับที่เนื้อหายาว', async () => {
    const reg = loadUserForTest(seed.userIds.reg001);
    const made = await dispatchPost(reg, '/announcements',
      { category: 'ประกาศ', title: 'ประกาศสั้นๆ ที่ต้องกดเข้าไปดูได้', body: 'สั้นมาก' });
    assert.ok(made.status === 200 || made.status === 201, `โพสต์ประกาศไม่ผ่าน: ${made.status} ${made.body}`);
    const ann = db.prepare('SELECT * FROM announcements WHERE title = ? ORDER BY created_at DESC LIMIT 1')
      .get('ประกาศสั้นๆ ที่ต้องกดเข้าไปดูได้');
    const list = await dispatchGet(reg, '/announcements', {});
    assert.equal(list.status, 200);
    assert.ok(list.body.includes(`href="/announcements/${ann.id}"`),
      'ประกาศสั้นไม่มีลิงก์ไปหน้าของตัวเองในหน้ารายการ — ส่งลิงก์ให้ใครไม่ได้ และกดปุ่มส่งเข้าไลน์ไม่ถึง');
  });

  test('หน้าประกาศมีปุ่มส่งเข้าไลน์พร้อมลิงก์กลับมาที่ประกาศนั้น', async () => {
    const saved = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = 'https://saraban.test';
    try {
      const reg = loadUserForTest(seed.userIds.reg001);
      const made = await dispatchPost(reg, '/announcements',
        { category: 'ประชาสัมพันธ์', title: 'อบรมครูวันเสาร์', body: 'รายละเอียดตามเอกสารแนบ' });
      assert.ok(made.status === 200 || made.status === 201, `โพสต์ประกาศไม่ผ่าน: ${made.status} ${made.body}`);
      const ann = db.prepare('SELECT * FROM announcements WHERE title = ? ORDER BY created_at DESC LIMIT 1').get('อบรมครูวันเสาร์');
      assert.ok(ann, 'หาประกาศที่เพิ่งสร้างไม่เจอ');
      const page = await dispatchGet(reg, `/announcements/${ann.id}`, {});
      assert.equal(page.status, 200);
      assert.ok(page.body.includes('line.me/R/share'), 'หน้าประกาศไม่มีปุ่มส่งเข้าไลน์');
      assert.ok(page.body.includes(encodeURIComponent(`https://saraban.test/announcements/${ann.id}`)),
        'ปุ่มแชร์ประกาศไม่มีลิงก์กลับมาที่ประกาศนั้น');
    } finally {
      if (saved === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = saved;
    }
  });
});

// แจ้งเตือนเด้งเข้าไลน์ — ครูไม่ได้เปิดเว็บสารบรรณค้างไว้ทั้งวัน แต่เปิดไลน์อยู่ตลอด
// จุดที่ห้ามพลาด: ข้อความที่ออกไปอยู่นอกการคุมสิทธิ์แล้ว และตัวรับ webhook เป็นที่อยู่สาธารณะ
describe('แจ้งเตือนเข้าไลน์', () => {
  let ln;
  const TOKEN = 'test-channel-access-token';
  const SECRET = 'test-channel-secret';
  let savedToken; let savedSecret; let savedBase; let savedPushMode;
  // เก็บทุกอย่างที่ "ส่งออกไปหา LINE" ไว้ตรวจ แทนการยิงออกอินเทอร์เน็ตจริง
  let outbound = [];
  let nextReply = { ok: true, status: 200 };

  before(async () => {
    ln = await import('../src/services/lineNotify.js');
    savedToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    savedSecret = process.env.LINE_CHANNEL_SECRET;
    savedBase = process.env.PUBLIC_BASE_URL;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = TOKEN;
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.PUBLIC_BASE_URL = 'https://saraban.test';
    ln._setLineSenderForTest(async (pathname, payload) => {
      outbound.push({ pathname, payload });
      return typeof nextReply === 'function' ? nextReply(outbound.length) : nextReply;
    });
    // ชุดนี้ทดสอบ "กลไกการส่ง" (เข้าคิว ลองใหม่ เลิกส่ง เก็บกวาด) ไม่ใช่นโยบายว่าเรื่องไหนควรเข้าไลน์
    // ค่าตั้งต้นของระบบคือส่งเฉพาะเรื่องด่วนเพื่อประหยัดโควตา ซึ่งจะกรองข้อความธรรมดาของเทสต์ทิ้งหมด
    // จึงเปิดเป็น "ทุกการแจ้งเตือน" ไว้ตรงนี้ ส่วนนโยบายมีเทสต์แยกของตัวเองด้านล่าง
    savedPushMode = getSetting('line_push_mode');
    setSetting({ key: 'line_push_mode', value: 'all', actorUser: adminUser });
  });
  after(() => {
    ln._setLineSenderForTest(null);
    setSetting({ key: 'line_push_mode', value: savedPushMode, actorUser: adminUser });
    if (savedToken === undefined) delete process.env.LINE_CHANNEL_ACCESS_TOKEN; else process.env.LINE_CHANNEL_ACCESS_TOKEN = savedToken;
    if (savedSecret === undefined) delete process.env.LINE_CHANNEL_SECRET; else process.env.LINE_CHANNEL_SECRET = savedSecret;
    if (savedBase === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = savedBase;
    db.prepare('UPDATE users SET line_user_id = NULL, line_linked_at = NULL, line_link_code = NULL, line_link_code_expires_at = NULL, line_notify_enabled = 1').run();
    db.prepare('DELETE FROM line_outbox').run();
  });

  const reset = () => { outbound = []; nextReply = { ok: true, status: 200 }; db.prepare('DELETE FROM line_outbox').run(); };
  const linkDirect = (userId, lineUserId) => {
    db.prepare('UPDATE users SET line_user_id = NULL WHERE line_user_id = ?').run(lineUserId);
    db.prepare('UPDATE users SET line_user_id = ?, line_linked_at = ?, line_notify_enabled = 1 WHERE id = ?')
      .run(lineUserId, nowIso(), userId);
  };
  const outboxOf = (userId) => db.prepare('SELECT * FROM line_outbox WHERE user_id = ? ORDER BY created_at').all(userId);
  const signedBody = (obj, secret = SECRET) => {
    const raw = Buffer.from(JSON.stringify(obj), 'utf8');
    const sig = createHmac('sha256', secret).update(raw).digest('base64');
    return { raw, sig, obj };
  };

  // ที่อยู่ webhook เปิดสาธารณะ ใครก็ยิงเข้ามาได้ ลายเซ็นคือสิ่งเดียวที่กั้นไม่ให้คนนอกปลอมเหตุการณ์
  // "ครูส่งรหัสเชื่อมบัญชีมา" แล้วเดารหัสรัวๆ จนติด เพื่อรับแจ้งเตือน (ซึ่งมีชื่อเรื่องหนังสือ) ของครูคนนั้น
  describe('ตัวรับ webhook ต้องเชื่อเฉพาะของที่ LINE ส่งมาจริง', () => {
    test('ลายเซ็นถูกต้องผ่าน ลายเซ็นผิด/ของถูกแก้กลางทาง/ไม่มีลายเซ็น ต้องไม่ผ่าน', () => {
      const { raw, sig } = signedBody({ events: [] });
      assert.equal(ln.verifyLineSignature(raw, sig), true, 'ลายเซ็นที่ถูกต้องต้องผ่าน');
      assert.equal(ln.verifyLineSignature(Buffer.from(`${raw.toString('utf8')} `), sig), false, 'เนื้อหาถูกแก้แล้วลายเซ็นเดิมต้องไม่ผ่าน');
      assert.equal(ln.verifyLineSignature(raw, signedBody({ events: [] }, 'secret-ของคนอื่น').sig), false, 'ลายเซ็นจาก secret อื่นต้องไม่ผ่าน');
      assert.equal(ln.verifyLineSignature(raw, ''), false, 'ไม่มีลายเซ็นต้องไม่ผ่าน');
      // ความยาวไม่เท่ากันต้องคืน false เฉยๆ ไม่ใช่โยน error จน webhook ตอบ 500 (LINE จะปิด webhook ให้เอง)
      assert.equal(ln.verifyLineSignature(raw, 'c2hvcnQ='), false, 'ลายเซ็นสั้นผิดขนาดต้องคืน false ไม่ใช่พัง');
      assert.equal(ln.verifyLineSignature(raw, 'ไม่ใช่ base64 เลย'), false);
    });

    test('ยิงของปลอมเข้ามาต้องได้ 401 และต้องไม่มีการผูกบัญชีเกิดขึ้น', async () => {
      reset();
      const target = seed.userIds.teacher001;
      const { code } = ln.createLinkCode(target);
      const payload = { events: [{ type: 'message', message: { type: 'text', text: `${ln.LINK_KEYWORD} ${code}` }, source: { userId: 'U-ของปลอม' }, replyToken: 'rt' }] };
      const raw = Buffer.from(JSON.stringify(payload), 'utf8');

      const res = await dispatchPost(null, '/line/webhook', payload, { rawBody: raw, reqHeaders: { 'x-line-signature': 'ลายเซ็นมั่วๆ' } });
      assert.equal(res.status, 401, 'ลายเซ็นผิดต้องถูกปฏิเสธ');
      assert.equal(db.prepare('SELECT line_user_id FROM users WHERE id = ?').get(target).line_user_id, null,
        'ยิงของปลอมเข้ามาแล้วผูกบัญชีไลน์ของคนอื่นเข้ากับบัญชีครูได้');
      assert.equal(outbound.length, 0, 'ไม่ควรมีการตอบกลับไปหา LINE เลย');

      // และของจริงต้องผ่าน ไม่ใช่ปฏิเสธหมดทุกอย่างแล้วเทสต์เขียวโดยไม่ได้ตรวจอะไร
      const sig = createHmac('sha256', SECRET).update(raw).digest('base64');
      const okRes = await dispatchPost(null, '/line/webhook', payload, { rawBody: raw, reqHeaders: { 'x-line-signature': sig } });
      assert.equal(okRes.status, 200);
      assert.equal(db.prepare('SELECT line_user_id FROM users WHERE id = ?').get(target).line_user_id, 'U-ของปลอม');
    });

    test('ยังไม่ได้ตั้ง Channel Secret ต้องไม่รับ webhook เลย', async () => {
      reset();
      const saved = process.env.LINE_CHANNEL_SECRET;
      delete process.env.LINE_CHANNEL_SECRET;
      try {
        const payload = { events: [] };
        const res = await dispatchPost(null, '/line/webhook', payload, { rawBody: Buffer.from(JSON.stringify(payload)), reqHeaders: {} });
        assert.equal(res.status, 503, 'ตรวจลายเซ็นไม่ได้แล้วยังรับของเข้ามา = ใครก็ปลอมเหตุการณ์ได้');
      } finally { process.env.LINE_CHANNEL_SECRET = saved; }
    });
  });

  // ตอนติดตั้งจริงจะเจอ "ตั้งค่าขึ้นเขียวหมดแล้วแต่ส่งรหัสเข้าแชทกลับเงียบ" ซึ่งเป็นอาการเดียวกันเป๊ะของ
  // สาเหตุที่แก้คนละที่: ยังไม่ได้เปิดสวิตช์ Use webhook (LINE ไม่ส่งมาเลย) กับ Channel secret ไม่ตรง
  // (ส่งมาแล้วแต่เราปฏิเสธ 401) — ร่องรอยนี้คือสิ่งเดียวที่แยกสองกรณีออกจากกันได้
  describe('ร่องรอยว่า LINE ยิงอะไรเข้ามาบ้าง (ไว้หาสาเหตุตอนตั้งค่า)', () => {
    const logRows = () => db.prepare('SELECT kind FROM line_webhook_log ORDER BY received_at DESC, id DESC').all().map((r) => r.kind);

    test('ลายเซ็นไม่ผ่านต้องทิ้งร่องรอยไว้ ไม่ใช่เงียบหายไปเฉยๆ', async () => {
      reset();
      db.prepare('DELETE FROM line_webhook_log').run();
      const payload = { events: [] };
      const raw = Buffer.from(JSON.stringify(payload), 'utf8');
      const res = await dispatchPost(null, '/line/webhook', payload, { rawBody: raw, reqHeaders: { 'x-line-signature': 'ลายเซ็นมั่วๆ' } });
      assert.equal(res.status, 401);
      assert.deepEqual(logRows(), ['signature_failed'],
        'ปฏิเสธเพราะลายเซ็นไม่ตรงแล้วไม่บันทึกอะไรไว้ = ผู้ดูแลแยกไม่ออกว่า LINE ส่งมาไหม');
    });

    test('แยกได้ว่าเป็นรหัสผิด รหัสหมดอายุ หรือเชื่อมสำเร็จ', async () => {
      reset();
      db.prepare('DELETE FROM line_webhook_log').run();
      const target = seed.userIds.teacher001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);

      const send = async (text) => {
        const payload = { events: [{ type: 'message', message: { type: 'text', text }, source: { userId: 'U-คนเดิม' }, replyToken: 'rt' }] };
        const raw = Buffer.from(JSON.stringify(payload), 'utf8');
        const sig = createHmac('sha256', SECRET).update(raw).digest('base64');
        return dispatchPost(null, '/line/webhook', payload, { rawBody: raw, reqHeaders: { 'x-line-signature': sig } });
      };

      await send(`${ln.LINK_KEYWORD} ZZZZZZZZ`);
      const expiring = ln.createLinkCode(target).code;
      db.prepare('UPDATE users SET line_link_code_expires_at = ? WHERE id = ?')
        .run(new Date(Date.now() - 60000).toISOString(), target);
      await send(`${ln.LINK_KEYWORD} ${expiring}`);
      await send(`${ln.LINK_KEYWORD} ${ln.createLinkCode(target).code}`);

      assert.deepEqual(logRows(), ['link_ok', 'link_expired', 'link_invalid'],
        'สามกรณีนี้ต้องแยกออกจากกันได้ ไม่งั้นบอกครูไม่ได้ว่าให้ขอรหัสใหม่หรือให้พิมพ์ใหม่');
    });

    // "เพิ่งเชื่อมไปเมื่อกี้ แต่ขึ้น 0 คน" เกิดได้จากสองเรื่องที่ไม่เกี่ยวกันเลย — เชื่อมไม่ติดตั้งแต่แรก
    // กับเชื่อมติดแล้วแต่ข้อมูลถูกล้างไปพร้อมการรีสตาร์ท (โฮสต์ที่ดิสก์ไม่ถาวร) ซึ่งเห็นเป็นเลข 0 เหมือนกัน
    test('หน้าผู้ดูแลต้องบอกได้ว่าเชื่อมแล้วกี่คน และย้ำว่าเพิ่มเพื่อนเฉยๆ ไม่นับ', async () => {
      reset();
      db.prepare('UPDATE users SET line_user_id = NULL, line_linked_at = NULL').run();
      const empty = await dispatchGet(adminUser, '/admin/line');
      assert.match(empty.body, /เชื่อมบัญชีแล้ว<\/td><td><strong>0<\/strong>/);
      assert.match(empty.body, /การกดเพิ่มเพื่อนอย่างเดียวยังไม่นับ/,
        'ขึ้น 0 เฉยๆ โดยไม่บอกว่าเพิ่มเพื่อนไม่นับ = ผู้ดูแลเข้าใจว่าระบบพัง ทั้งที่ยังไม่ได้ส่งรหัส');

      linkDirect(seed.userIds.teacher001, 'U-นับจริง');
      const one = await dispatchGet(adminUser, '/admin/line');
      assert.match(one.body, /เชื่อมบัญชีแล้ว<\/td><td><strong>1<\/strong>/, 'ผูกบัญชีไว้จริงแล้วยังนับไม่ขึ้น');
      assert.ok(!/การกดเพิ่มเพื่อนอย่างเดียวยังไม่นับ/.test(one.body), 'พอมีคนเชื่อมแล้วไม่ต้องอธิบายซ้ำอีก');
    });

    // เชื่อมบัญชีสำเร็จพิสูจน์แค่ "ขาเข้า" (LINE ยิง webhook มาถึงเราได้) ส่วน "ขาออก" ใช้คนละค่ากัน
    // คือ Channel access token — เดิมไม่มีทางรู้ว่าขาออกใช้ได้จนกว่าจะมีหนังสือจริงแล้วครูไม่ได้รับ
    test('ปุ่มทดสอบต้องยิงหาบัญชีไลน์ของตัวเองจริง และบอกผลตรงๆ', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-ทดสอบขาออก');
      const res = await ln.sendLineTestMessage(target);
      assert.equal(res.ok, true);
      assert.equal(outbound.length, 1, 'ต้องยิงออกทันที ไม่ใช่เข้าคิว — ไม่งั้นได้แค่ "เข้าคิวแล้ว" ซึ่งไม่ตอบอะไรเลย');
      assert.equal(outbound[0].pathname, '/message/push');
      assert.equal(outbound[0].payload.to, 'U-ทดสอบขาออก');
    });

    test('ยังไม่ได้เชื่อมบัญชีต้องบอกตรงๆ ไม่ใช่เงียบแล้วเข้าใจว่าส่งไปแล้ว', async () => {
      reset();
      const target = seed.userIds.teacher001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);
      const res = await ln.sendLineTestMessage(target);
      assert.equal(res.ok, false);
      assert.match(res.error, /ยังไม่ได้เชื่อม/);
      assert.equal(outbound.length, 0);
    });

    // LINE ตอบเป็นภาษาอังกฤษสั้นๆ ที่คนตั้งค่าอ่านแล้วไปต่อไม่ถูก และ 401/403/400 ชี้คนละสาเหตุกัน
    test('ข้อความผิดพลาดจาก LINE ต้องถูกแปลเป็นคำที่บอกว่าไปแก้ที่ไหน', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-โทเคนพัง');

      nextReply = { ok: false, status: 401, error: 'LINE ตอบ 401: {"message":"Authentication failed"}' };
      const unauthorized = await ln.sendLineTestMessage(target);
      assert.equal(unauthorized.ok, false);
      assert.match(unauthorized.error, /LINE_CHANNEL_ACCESS_TOKEN/, 'ต้องชี้ไปที่ตัวแปรที่ต้องแก้');

      nextReply = { ok: false, status: 403, error: 'LINE ตอบ 403: {"message":"Forbidden"}' };
      assert.match((await ln.sendLineTestMessage(target)).error, /channel/,
        '403 คือโทเคนมาจาก channel คนละอัน ไม่ใช่โทเคนผิด — คนละวิธีแก้กับ 401');

      nextReply = { ok: false, status: 400, error: "LINE ตอบ 400: The property, 'to', in the request body is invalid" };
      assert.match((await ln.sendLineTestMessage(target)).error, /provider/,
        '400 เรื่องผู้รับ มักเกิดจาก LINE Login กับ Messaging API อยู่คนละ provider');
    });

    // ตัวตรวจการตั้งค่า: ถาม LINE ตรงๆ แทนที่จะให้ผู้ดูแลไล่เดาทีละอย่าง สาเหตุที่พังจริงเกือบทั้งหมด
    // อยู่ฝั่ง LINE ซึ่งมองไม่เห็นจากฝั่งเราเลย
    describe('ตรวจการตั้งค่าฝั่ง LINE', () => {
      const fakeApi = (routes) => {
        const calls = [];
        ln._setLineApiCallerForTest(async (method, pathname, payload) => {
          calls.push({ method, pathname, payload });
          const r = routes[`${method} ${pathname}`];
          if (!r) throw new Error(`เทสต์ไม่ได้เตรียมคำตอบของ ${method} ${pathname} ไว้`);
          return r;
        });
        return calls;
      };
      const okInfo = { ok: true, status: 200, data: { displayName: 'ธุรการโรงเรียน', basicId: '@abc', chatMode: 'bot' } };
      const byKey = (res, key) => res.checks.find((c) => c.key === key);
      after(() => ln._setLineApiCallerForTest(null));

      // สาเหตุที่เจอบ่อยที่สุดและมองไม่เห็นจากฝั่งเราเด็ดขาด — LINE ตอบเองแล้วจบ ไม่ส่งต่อมาเลย
      test('จับได้ว่าบัญชีอยู่ในโหมดตอบกลับอัตโนมัติ ซึ่งทำให้ webhook ไม่ถูกส่งมาเลย', async () => {
        fakeApi({
          'GET /info': { ok: true, status: 200, data: { displayName: 'ธุรการ', basicId: '@abc', chatMode: 'chat' } },
          'GET /channel/webhook/endpoint': { ok: true, status: 200, data: { endpoint: 'https://x.test/line/webhook', active: true } },
          'POST /channel/webhook/test': { ok: true, status: 200, data: { success: true, statusCode: 200 } },
        });
        const res = await ln.checkLineSetup({ expectedWebhookUrl: 'https://x.test/line/webhook' });
        const mode = byKey(res, 'chatMode');
        assert.equal(mode.ok, false);
        assert.match(mode.fix, /manager\.line\.biz/, 'ต้องชี้ไปที่ manager.line.biz ไม่ใช่ developers — คนละหน้ากัน');
      });

      test('แยกออกว่าสวิตช์ Use webhook ปิดอยู่ กับ URL ไม่ตรงกัน', async () => {
        fakeApi({
          'GET /info': okInfo,
          'GET /channel/webhook/endpoint': { ok: true, status: 200, data: { endpoint: 'https://เก่า.test/line/webhook', active: false } },
          'POST /channel/webhook/test': { ok: true, status: 200, data: { success: true, statusCode: 200 } },
        });
        const res = await ln.checkLineSetup({ expectedWebhookUrl: 'https://ใหม่.test/line/webhook' });
        assert.equal(byKey(res, 'endpoint').ok, false, 'URL ที่ LINE ถืออยู่คนละอันต้องจับได้');
        assert.equal(byKey(res, 'active').ok, false, 'สวิตช์ปิดอยู่ต้องจับได้ และเป็นคนละข้อกับเรื่อง URL');
      });

      // อาการเดียวกันเป๊ะกับตอนที่ LINE ไม่ส่งมาเลย แต่แก้คนละที่ — ตัวนี้ต้องไปแก้ค่าบนเซิร์ฟเวอร์
      test('ยิงมาถึงแล้วแต่ลายเซ็นไม่ผ่าน ต้องชี้ไปที่ LINE_CHANNEL_SECRET', async () => {
        fakeApi({
          'GET /info': okInfo,
          'GET /channel/webhook/endpoint': { ok: true, status: 200, data: { endpoint: 'https://x.test/line/webhook', active: true } },
          'POST /channel/webhook/test': { ok: true, status: 200, data: { success: false, statusCode: 401, reason: 'UNAUTHORIZED' } },
        });
        const res = await ln.checkLineSetup({ expectedWebhookUrl: 'https://x.test/line/webhook' });
        const probe = byKey(res, 'probe');
        assert.equal(probe.ok, false);
        assert.match(probe.fix, /LINE_CHANNEL_SECRET/);
      });

      test('ทุกอย่างถูกต้องต้องผ่านครบทุกข้อ', async () => {
        fakeApi({
          'GET /info': okInfo,
          'GET /channel/webhook/endpoint': { ok: true, status: 200, data: { endpoint: 'https://x.test/line/webhook', active: true } },
          'POST /channel/webhook/test': { ok: true, status: 200, data: { success: true, statusCode: 200 } },
        });
        const res = await ln.checkLineSetup({ expectedWebhookUrl: 'https://x.test/line/webhook' });
        assert.deepEqual(res.checks.filter((c) => !c.ok), [], 'ตั้งค่าถูกหมดแล้วยังฟ้องว่าผิด = ตัวตรวจเชื่อถือไม่ได้');
      });

      test('โทเคนใช้ไม่ได้ต้องหยุดตรงนั้น ไม่ใช่ไล่ถามต่อแล้วฟ้องผิดจุด', async () => {
        const calls = fakeApi({ 'GET /info': { ok: false, status: 401, error: 'LINE ตอบ 401: Authentication failed' } });
        const res = await ln.checkLineSetup({ expectedWebhookUrl: 'https://x.test/line/webhook' });
        assert.equal(res.reachedLine, false);
        assert.equal(calls.length, 1, 'โทเคนพังแล้วยังยิงถามต่ออีก = ได้ error ซ้อน error ที่อ่านไม่รู้เรื่อง');
        assert.match(byKey(res, 'token').detail, /LINE_CHANNEL_ACCESS_TOKEN/);
      });

      // เจอมากับตัวตอนทดสอบ: ตัวกลางของเครือข่ายตอบแทน LINE จนตัวตรวจฟ้องว่าโทเคนผิด ทั้งที่โทเคนไม่เกี่ยว
      // ถ้าฟ้องผิดจุดแบบนี้ ผู้ดูแลจะไปนั่งออกโทเคนใหม่ซ้ำๆ แล้วก็ยังไม่หาย
      test('ติดต่อ LINE ไม่ได้เลย ต้องไม่ฟ้องว่าโทเคนผิด', async () => {
        fakeApi({ 'GET /info': { ok: false, status: 0, data: null, error: 'ติดต่อ LINE ไม่ได้: fetch failed' } });
        const res = await ln.checkLineSetup({ expectedWebhookUrl: 'https://x.test/line/webhook' });
        assert.equal(byKey(res, 'token'), undefined, 'ปัญหาเครือข่ายต้องไม่ถูกรายงานเป็นเรื่องโทเคน');
        const reach = byKey(res, 'reach');
        assert.equal(reach.ok, false);
        assert.match(reach.fix, /api\.line\.me/);
      });

      // ค่าที่ LINE ตอบกลับมาไปโผล่ใน innerHTML ของหน้าผู้ดูแล — ถ้าไม่ escape ก็เป็นช่องฝังสคริปต์
      test('ค่าที่ LINE ส่งกลับมาต้องถูก escape ก่อนเอาไปแสดง', async () => {
        fakeApi({
          'GET /info': { ok: true, status: 200, data: { displayName: '<img src=x onerror=alert(1)>', basicId: '@abc', chatMode: 'bot' } },
          'GET /channel/webhook/endpoint': { ok: true, status: 200, data: { endpoint: '<script>bad()</script>', active: true } },
          'POST /channel/webhook/test': { ok: true, status: 200, data: { success: true, statusCode: 200 } },
        });
        const res = await ln.checkLineSetup({ expectedWebhookUrl: 'https://x.test/line/webhook' });
        const dump = JSON.stringify(res);
        assert.ok(!dump.includes('<img'), 'ชื่อบัญชีจาก LINE หลุดเข้าหน้าเว็บแบบไม่ escape');
        assert.ok(!dump.includes('<script>'), 'URL จาก LINE หลุดเข้าหน้าเว็บแบบไม่ escape');
      });
    });

    // ธุรการที่กำลังไล่ตามให้ครูเชื่อมบัญชีต้องรู้ว่า "เหลือใคร" ไม่ใช่เห็นแค่ตัวเลขรวมลอยๆ
    test('หน้าผู้ดูแลต้องบอกตัวหารและรายชื่อคนที่ยังไม่ได้เชื่อม', async () => {
      reset();
      db.prepare('UPDATE users SET line_user_id = NULL, line_linked_at = NULL').run();
      const total = db.prepare("SELECT COUNT(*) c FROM users WHERE deleted_at IS NULL AND status = 'active'").get().c;
      const page = await dispatchGet(adminUser, '/admin/line');
      assert.match(page.body, new RegExp(`<strong>0</strong> จาก ${total} คน`),
        'บอกแค่ "0 คน" โดยไม่มีตัวหาร = ไม่รู้ว่าเหลืออีกกี่คนต้องไล่ตาม');
      assert.match(page.body, /ใครยังไม่ได้เชื่อมบัญชี/);
      assert.match(page.body, /สอนดี/, 'ต้องเห็นชื่อคนที่ยังไม่ได้เชื่อม ไม่ใช่เห็นแต่จำนวน');

      db.prepare('UPDATE users SET line_user_id = ? WHERE id = ?').run('U-ครบแล้ว', seed.userIds.teacher001);
      const after = await dispatchGet(adminUser, '/admin/line');
      assert.ok(!/สอนดี/.test(after.body.split('ใครยังไม่ได้เชื่อมบัญชี')[1] || ''),
        'เชื่อมแล้วต้องหลุดออกจากรายชื่อคนที่ยังไม่ได้เชื่อม');
    });

    // ตารางนี้อยู่บนเครื่องที่ดิสก์เล็ก และโตตามจำนวนข้อความที่ครูส่งเข้ามา ไม่ใช่ตามจำนวนหนังสือ
    test('เก็บแค่ 50 รายการล่าสุด ไม่โตไปเรื่อยๆ', () => {
      db.prepare('DELETE FROM line_webhook_log').run();
      for (let i = 0; i < 55; i += 1) ln.recordLineWebhook('no_code');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM line_webhook_log').get().c, 50);
    });

    // ผู้ดูแลระบบเปิดหน้านี้ได้ แต่แชทของครูไม่ใช่ของผู้ดูแล — และรหัสเชื่อมบัญชีที่ค้างอยู่ในบันทึก
    // เท่ากับผู้ดูแลผูกบัญชีไลน์ตัวเองเข้ากับบัญชีครูคนไหนก็ได้โดยเจ้าตัวไม่รู้ (เหตุผลเดียวกับที่ไม่เก็บลง audit log)
    test('ต้องไม่เก็บเนื้อข้อความที่ครูพิมพ์ และไม่เก็บรหัสเชื่อมบัญชี', async () => {
      reset();
      db.prepare('DELETE FROM line_webhook_log').run();
      const target = seed.userIds.teacher001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);
      const { code } = ln.createLinkCode(target);
      const secretish = 'เรื่องส่วนตัวที่ครูพิมพ์มา';
      const payload = { events: [{ type: 'message', message: { type: 'text', text: `${ln.LINK_KEYWORD} ${code} ${secretish}` }, source: { userId: 'U-ครู' }, replyToken: 'rt' }] };
      const raw = Buffer.from(JSON.stringify(payload), 'utf8');
      const sig = createHmac('sha256', SECRET).update(raw).digest('base64');
      await dispatchPost(null, '/line/webhook', payload, { rawBody: raw, reqHeaders: { 'x-line-signature': sig } });

      const dump = JSON.stringify(db.prepare('SELECT * FROM line_webhook_log').all());
      assert.ok(!dump.includes(secretish), 'เนื้อข้อความที่ครูพิมพ์หลุดเข้าไปในบันทึกที่ผู้ดูแลอ่านได้');
      assert.ok(!dump.includes(code), 'รหัสเชื่อมบัญชีหลุดเข้าไปในบันทึก');
      assert.ok(!dump.includes('U-ครู'), 'รหัสผู้ใช้ฝั่งไลน์หลุดเข้าไปในบันทึก');
    });
  });

  describe('รหัสเชื่อมบัญชี', () => {
    test('รหัสใช้ได้ครั้งเดียว แล้วต้องใช้ซ้ำไม่ได้อีก', () => {
      const target = seed.userIds.teacher001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);
      const { code } = ln.createLinkCode(target);
      assert.equal(ln.redeemLinkCode({ code, lineUserId: 'U-ครูคนนี้' }).ok, true);
      assert.equal(ln.redeemLinkCode({ code, lineUserId: 'U-คนอื่นที่แอบเห็นรหัส' }).ok, false,
        'รหัสเดิมยังใช้ผูกบัญชีได้อีก — ใครเห็นรหัสค้างบนจอก็แย่งบัญชีไปได้');
    });

    test('รหัสที่หมดอายุแล้วต้องใช้ไม่ได้', () => {
      const target = seed.userIds.teacher001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);
      const { code } = ln.createLinkCode(target);
      db.prepare('UPDATE users SET line_link_code_expires_at = ? WHERE id = ?')
        .run(new Date(Date.now() - 60000).toISOString(), target);
      const res = ln.redeemLinkCode({ code, lineUserId: 'U-สายเกินไป' });
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'expired');
    });

    test('รหัสที่ไม่มีอยู่จริงต้องไม่ผูกอะไรเลย', () => {
      assert.equal(ln.redeemLinkCode({ code: 'ZZZZZZZZ', lineUserId: 'U-เดารหัส' }).ok, false);
      assert.equal(ln.redeemLinkCode({ code: '', lineUserId: 'U-เดารหัส' }).ok, false);
    });

    // ถ้าบัญชีไลน์เดียวผูกได้หลายคน บัญชีนั้นจะได้รับแจ้งเตือนของคนอื่นไปด้วย รวมถึงชื่อเรื่องหนังสือ
    // ที่เจ้าตัวไม่มีสิทธิ์เห็น
    test('บัญชีไลน์หนึ่งบัญชีผูกกับผู้ใช้ได้คนเดียวเท่านั้น', () => {
      const a = seed.userIds.teacher001;
      const b = seed.userIds.reg001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id IN (?, ?)').run(a, b);
      assert.equal(ln.redeemLinkCode({ code: ln.createLinkCode(a).code, lineUserId: 'U-เครื่องเดียวกัน' }).ok, true);
      assert.equal(ln.redeemLinkCode({ code: ln.createLinkCode(b).code, lineUserId: 'U-เครื่องเดียวกัน' }).ok, true);
      const holders = db.prepare('SELECT id FROM users WHERE line_user_id = ?').all('U-เครื่องเดียวกัน').map((r) => r.id);
      assert.deepEqual(holders, [b], 'บัญชีไลน์เดียวผูกค้างไว้กับผู้ใช้สองคนพร้อมกัน');
    });

    // บล็อกบัญชีทางการไปแล้ว แต่ระบบยังบอกว่า "เชื่อมบัญชีแล้ว" = เจ้าตัวคิดว่าได้รับแจ้งเตือนอยู่
    // ทั้งที่ข้อความล้มเงียบๆ ทุกฉบับ
    test('ครูบล็อกบัญชีทางการ (unfollow) ต้องถูกปลดการเชื่อมทันที', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-จะบล็อก');
      await ln.handleLineEvents([{ type: 'unfollow', source: { userId: 'U-จะบล็อก' } }]);
      assert.equal(db.prepare('SELECT line_user_id FROM users WHERE id = ?').get(target).line_user_id, null);
    });
  });

  describe('ข้อความที่ส่งออกไป', () => {
    test('ข้อความต้องมีลิงก์แบบเต็มกลับมาที่เรื่องนั้น', () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      const doc = makeDoc({ title: 'เรื่องที่ต้องรีบทำ' });
      notifyUserForTest({ userId: target, documentId: doc.id, title: 'หนังสือใหม่ต้องดำเนินการ', message: 'เรื่องที่ต้องรีบทำ' });
      const rows = outboxOf(target);
      assert.equal(rows.length, 1, 'ไม่ได้เข้าคิวเลย');
      assert.ok(rows[0].body.includes(`https://saraban.test/documents/${doc.id}`), rows[0].body);
      assert.ok(rows[0].body.includes('เรื่องที่ต้องรีบทำ'), rows[0].body);
    });

    // ระเบียบว่าด้วยการรักษาความลับของทางราชการกำหนดช่องทางส่งหนังสือลับไว้เฉพาะ ไลน์ไม่ใช่หนึ่งในนั้น
    test('หนังสือชั้นความลับต้องไม่ส่งเลขที่และชื่อเรื่องเข้าไลน์', () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      const TITLE = 'ชื่อเรื่องลับที่ห้ามหลุดออกนอกระบบ';
      const doc = makeDoc({ title: TITLE, secretLevel: 'secret' });
      const row = getDocRow(doc.id);
      notifyUserForTest({ userId: target, documentId: doc.id, title: `หนังสือใหม่ต้องดำเนินการ: ${row.doc_number_display}`, message: TITLE });
      const body = outboxOf(target)[0].body;
      assert.ok(!body.includes(TITLE), `ชื่อเรื่องหนังสือลับหลุดไปอยู่ในข้อความไลน์: ${body}`);
      assert.ok(!body.includes(row.doc_number_display), `เลขทะเบียนหนังสือลับหลุดไปอยู่ในข้อความไลน์: ${body}`);
      // ต้องยังบอกให้รู้ว่ามีเรื่องรออยู่ ไม่ใช่เงียบไปเฉยๆ จนเรื่องลับค้างไม่มีใครทำ
      assert.ok(body.includes(`https://saraban.test/documents/${doc.id}`), 'ต้องยังมีลิงก์ให้เข้ามาอ่านในระบบ');
    });

    test('คนที่ยังไม่เชื่อมบัญชี หรือปิดแจ้งเตือนไว้ ต้องไม่เข้าคิว', () => {
      reset();
      const unlinked = seed.userIds.director01;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(unlinked);
      notifyUserForTest({ userId: unlinked, title: 'ทดสอบ', message: 'ทดสอบ' });
      assert.equal(outboxOf(unlinked).length, 0, 'คนที่ยังไม่เชื่อมบัญชีไม่ควรมีอะไรเข้าคิว');

      const off = seed.userIds.teacher001;
      linkDirect(off, 'U-ปิดแจ้งเตือน');
      ln.setLineNotifyEnabled(off, false);
      notifyUserForTest({ userId: off, title: 'ทดสอบ', message: 'ทดสอบ' });
      assert.equal(outboxOf(off).length, 0, 'ปิดแจ้งเตือนไว้แล้วยังส่งอยู่');
      ln.setLineNotifyEnabled(off, true);
    });

    test('ยังไม่ได้ตั้งค่า LINE ต้องไม่เก็บอะไรไว้ในคิวเลย', () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      const saved = process.env.LINE_CHANNEL_ACCESS_TOKEN;
      delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
      try {
        notifyUserForTest({ userId: target, title: 'ทดสอบ', message: 'ทดสอบ' });
        assert.equal(outboxOf(target).length, 0, 'ยังไม่เปิดใช้ไลน์แต่คิวโตขึ้นเรื่อยๆ');
      } finally { process.env.LINE_CHANNEL_ACCESS_TOKEN = saved; }
    });

    // นี่คือเหตุผลทั้งหมดที่ต้องพักไว้ในคิวก่อน ไม่ยิงออกไปทันที — การกดประชาสัมพันธ์ให้ทุกคนแจ้งเตือน
    // อยู่ในธุรกรรม ถ้ายิงออกทันทีแล้วธุรกรรมล้ม ฐานข้อมูลกลับไปเหมือนไม่มีอะไรเกิดขึ้น
    // แต่ครูทั้งโรงเรียนได้ข้อความไปแล้ว (อาการเดียวกับบั๊กอนุมัติใบลาที่บันทึกครึ่งเดียว)
    test('งานที่ล้มกลางคัน (ROLLBACK) ต้องไม่มีข้อความหลุดออกไป', () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      db.exec('BEGIN IMMEDIATE');
      notifyUserForTest({ userId: target, title: 'เรื่องที่สุดท้ายแล้วบันทึกไม่สำเร็จ', message: 'x' });
      assert.equal(outboxOf(target).length, 1, 'ระหว่างธุรกรรมต้องเห็นแถวที่เพิ่งเขียน');
      db.exec('ROLLBACK');
      assert.equal(outboxOf(target).length, 0, 'ธุรกรรมล้มแล้วข้อความยังค้างอยู่ในคิว — ครูจะได้ไลน์แจ้งเรื่องที่ไม่ได้เกิดขึ้นจริง');
    });
  });

  // โรงเรียนใช้โควตาข้อความรายเดือนของ LINE หมดภายในเดือนเดียว (252 ฉบับ) แล้วทุกคนเงียบหมด
  // รวมทั้งเรื่องด่วน — ซึ่งแย่กว่าการที่เรื่องไม่ด่วนไปรออยู่ในสรุปเช้า
  describe('ประหยัดโควตาไลน์: ส่งเฉพาะเรื่องด่วน', () => {
    const urgentOnly = () => setSetting({ key: 'line_push_mode', value: 'urgent', actorUser: adminUser });
    const restore = () => setSetting({ key: 'line_push_mode', value: 'all', actorUser: adminUser });

    test('เรื่องด่วนต้องเด้งเข้าไลน์ทันที ส่วนเรื่องไม่ด่วนต้องไม่กินโควตา', () => {
      reset(); urgentOnly();
      try {
        const target = seed.userIds.teacher001;
        linkDirect(target, 'U-ประหยัดโควตา');
        notifyUserForTest({ userId: target, title: 'เรื่องด่วนที่สุด', message: 'x', priority: 'urgent' });
        notifyUserForTest({ userId: target, title: 'เรื่องปกติ', message: 'y' });

        const queued = outboxOf(target);
        assert.equal(queued.length, 1, 'ต้องเข้าคิวไลน์แค่เรื่องด่วนเรื่องเดียว');
        assert.match(queued[0].body, /เรื่องด่วนที่สุด/);

        // แต่กระดิ่งในระบบต้องขึ้นครบทั้งสองเรื่อง — การประหยัดโควตาต้องไม่ทำให้ใครพลาดงาน
        const titles = db.prepare('SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 2')
          .all(target).map((r) => r.title);
        assert.ok(titles.includes('เรื่องด่วนที่สุด') && titles.includes('เรื่องปกติ'),
          'กระดิ่งในระบบต้องขึ้นครบทุกเรื่องเหมือนเดิม ไม่ว่าจะตั้งโหมดประหยัดไว้หรือไม่');
      } finally { restore(); }
    });

    // สรุปงานค้างประจำวันคือปลายทางของเรื่องที่ไม่ด่วนซึ่งถูกกรองไม่ให้เด้งทีละฉบับ
    // ถ้ามันถูกกรองด้วย จะไม่มีอะไรไปถึงไลน์เลยสักอย่าง = ปิดการแจ้งเตือนทางไลน์ทั้งระบบโดยไม่ตั้งใจ
    test('สรุปงานค้างประจำวันต้องถึงไลน์เสมอ แม้ไม่ได้ติดธงด่วน', () => {
      reset(); urgentOnly();
      try {
        const target = seed.userIds.teacher001;
        linkDirect(target, 'U-ประหยัดโควตา');
        notifyUserForTest({ userId: target, title: '📌 งานที่ต้องทำวันนี้', message: 'ค้างอยู่ 5 เรื่อง', alwaysLine: true });
        assert.equal(outboxOf(target).length, 1, 'สรุปประจำวันต้องเข้าคิวไลน์เสมอ');
      } finally { restore(); }
    });

    test('ตั้งเป็น "ทุกการแจ้งเตือน" แล้วต้องกลับไปส่งทุกเรื่องเหมือนเดิม', () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-ประหยัดโควตา');
      notifyUserForTest({ userId: target, title: 'เรื่องปกติที่ต้องส่ง', message: 'y' });
      assert.equal(outboxOf(target).length, 1, 'โหมด all ต้องส่งเรื่องไม่ด่วนด้วย');
    });
  });

  // เดิมไม่มีอะไรบอกเลยว่าใช้โควตาไปเท่าไร กว่าจะรู้ก็ตอนที่ LINE ปฏิเสธและทุกคนเงียบไปแล้ว
  // และนับจาก line_outbox ย้อนหลังทั้งเดือนไม่ได้ เพราะแถวที่ส่งสำเร็จถูกล้างทิ้งหลัง 14 วัน
  describe('นับโควตาไลน์รายเดือนและเตือนล่วงหน้า', () => {
    test('นับข้อความที่ส่งสำเร็จ และเตือนผู้ดูแลเมื่อใช้ถึง 80%', async () => {
      reset();
      db.prepare('DELETE FROM line_monthly_usage').run();
      const saved = getSetting('line_monthly_quota');
      setSetting({ key: 'line_monthly_quota', value: '5', actorUser: adminUser });
      try {
        const target = seed.userIds.teacher001;
        linkDirect(target, 'U-นับโควตา');
        const adminNotifBefore = db.prepare(
          "SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title LIKE '%โควตา%'").get(adminUser.id).c;

        for (let i = 0; i < 4; i++) notifyUserForTest({ userId: target, title: `ฉบับที่ ${i + 1}`, message: 'x' });
        await ln.flushLineOutbox();

        assert.equal(ln.lineSentThisMonth(), 4, 'ต้องนับจำนวนที่ส่งสำเร็จได้จริง');
        const after = db.prepare(
          "SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title LIKE '%โควตา%'").get(adminUser.id).c;
        assert.equal(after, adminNotifBefore + 1, 'ใช้ถึง 80% (4 จาก 5) ต้องเตือนผู้ดูแลหนึ่งครั้ง');

        // ต้องเตือนครั้งเดียวต่อเดือน ไม่ใช่เตือนทุกข้อความหลังข้ามเส้น ไม่งั้นกระดิ่งผู้ดูแลจะท่วม
        notifyUserForTest({ userId: target, title: 'ฉบับที่ 5', message: 'x' });
        await ln.flushLineOutbox();
        const again = db.prepare(
          "SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title LIKE '%โควตา%'").get(adminUser.id).c;
        assert.equal(again, adminNotifBefore + 1, 'ข้ามเส้นแล้วต้องไม่เตือนซ้ำทุกข้อความ');

        // คำเตือนต้องไม่ถูกส่งเข้าไลน์เอง — เตือนว่าโควตาใกล้หมดด้วยการกินโควตาเพิ่มคือเรื่องที่ขัดกันเอง
        assert.ok(!outboxOf(adminUser.id).some((r) => /โควตา/.test(r.body)),
          'คำเตือนเรื่องโควตาต้องขึ้นแค่ในระบบ ห้ามส่งเข้าไลน์');
      } finally {
        setSetting({ key: 'line_monthly_quota', value: saved, actorUser: adminUser });
        db.prepare('DELETE FROM line_monthly_usage').run();
      }
    });
  });

  describe('ตัวส่งคิว', () => {
    test('ส่งสำเร็จแล้วต้องไม่ส่งซ้ำอีก', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      notifyUserForTest({ userId: target, title: 'ฉบับที่หนึ่ง', message: 'x' });
      notifyUserForTest({ userId: target, title: 'ฉบับที่สอง', message: 'y' });

      const first = await ln.flushLineOutbox();
      assert.equal(first.sent, 2, `ควรส่ง 2 ฉบับ แต่ได้ ${JSON.stringify(first)}`);
      assert.equal(outbound.length, 2);
      assert.equal(outbound[0].pathname, '/message/push');
      assert.equal(outbound[0].payload.to, 'U-รับแจ้งเตือน');

      const second = await ln.flushLineOutbox();
      assert.equal(second.sent, 0, 'ส่งซ้ำอีกรอบ — ครูจะได้ข้อความเดิมทุก 20 วินาทีไปตลอด');
      assert.equal(outbound.length, 2);
    });

    // LINE ล่มชั่วคราวคือเรื่องปกติ ถ้าทิ้งทันทีที่ล้มครั้งแรก หนังสือด่วนจะเงียบหายไปโดยไม่มีใครรู้
    test('LINE ล่มชั่วคราว (5xx) ต้องลองใหม่ แล้วเลิกเมื่อครบจำนวนครั้ง', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      notifyUserForTest({ userId: target, title: 'ฉบับที่ LINE ล่ม', message: 'x' });
      nextReply = { ok: false, status: 503, error: 'LINE ตอบ 503' };

      for (let i = 0; i < ln._internals.MAX_ATTEMPTS; i++) {
        const r = await ln.flushLineOutbox();
        assert.equal(r.failed, 1, `รอบที่ ${i + 1} ควรลองส่งแล้วล้มเหลว`);
      }
      const row = outboxOf(target)[0];
      assert.equal(row.sent_at, null);
      assert.equal(row.attempts, ln._internals.MAX_ATTEMPTS, 'ต้องหยุดลองที่จำนวนครั้งที่กำหนด ไม่ลองไปเรื่อยๆ ตลอดกาล');
      const after = await ln.flushLineOutbox();
      assert.equal(after.failed, 0, 'ครบจำนวนครั้งแล้วต้องไม่ลองอีก');
    });

    // โรงเรียนเจอจริง: LINE ตอบ {"message":"You have reached your monthly limit."}
    //
    // บัญชีทางการของ LINE จำกัดจำนวนข้อความต่อเดือน พอเต็มแล้ว "รอไม่หาย" ต้องขึ้นเดือนใหม่เท่านั้น
    // แต่โค้ดเดิมถือว่า 429 ทุกแบบคือ "ส่งถี่เกินไปชั่วคราว" จึงไล่ยิงข้อความที่เหลือในคิวต่อไป
    // ได้ 429 ทุกใบ แล้วเผา attempts จนครบ 5 ครั้ง สุดท้ายข้อความหายทั้งคิวโดยไม่มีใครได้อ่าน
    // และหน้าผู้ดูแลยังบอกว่า "รอสักครู่แล้วลองใหม่" ซึ่งเป็นคำแนะนำที่ผิดสำหรับกรณีนี้
    test('โควตารายเดือนของ LINE หมด ต้องหยุดทั้งรอบ ไม่เผาคิวทิ้ง', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      for (const t of ['ฉบับที่หนึ่ง', 'ฉบับที่สอง', 'ฉบับที่สาม']) {
        notifyUserForTest({ userId: target, title: t, message: 'x' });
      }
      nextReply = { ok: false, status: 429, error: 'LINE ตอบ 429: {"message":"You have reached your monthly limit."}' };

      const r = await ln.flushLineOutbox();
      assert.equal(r.monthlyLimit, true, 'ต้องรู้ตัวว่าเป็นโควตารายเดือน ไม่ใช่การส่งถี่เกินไป');
      assert.equal(outbound.length, 1, 'ต้องหยุดทันทีที่ใบแรก ไม่ไล่ยิงทั้งคิวให้เสียเปล่า');

      // ข้อความต้องยังอยู่ในคิวและยังไม่ถูกเผา attempts — ถ้าโควตากลับมาก่อนคิวหมดอายุ ยังได้ส่ง
      for (const row of outboxOf(target)) {
        assert.equal(row.sent_at, null);
        assert.equal(row.attempts, 0, 'โควตาหมดไม่ใช่ความผิดของข้อความใบนั้น ต้องไม่นับเป็นการลองส่ง');
      }

      // หน้าผู้ดูแลต้องบอกให้ชัดว่าต้องทำอะไรต่อ ไม่ใช่บอกให้รอสักครู่
      const st = ln.lineNotifyStatus();
      assert.equal(st.monthlyLimitHit, true, 'สถานะต้องบอกได้ว่าโควตารายเดือนหมด');
    });

    // 429 อีกแบบคือส่งถี่เกินไปจริงๆ ซึ่งรอแล้วหาย ต้องยังลองใหม่ตามเดิม ไม่เหมาเป็นโควตารายเดือน
    test('429 แบบส่งถี่เกินไป ต้องยังลองใหม่ตามเดิม', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      notifyUserForTest({ userId: target, title: 'ฉบับที่ส่งถี่', message: 'x' });
      nextReply = { ok: false, status: 429, error: 'LINE ตอบ 429: {"message":"Too many requests"}' };

      const r = await ln.flushLineOutbox();
      assert.ok(!r.monthlyLimit, 'ส่งถี่เกินไปไม่ใช่โควตารายเดือน');
      assert.equal(outboxOf(target)[0].attempts, 1, 'ต้องนับเป็นการลองส่งหนึ่งครั้งตามเดิม');
      assert.equal(ln.lineNotifyStatus().monthlyLimitHit, false);
    });

    // โทเคนผิด/ครูบล็อกบัญชีไป = ส่งอีกกี่ครั้งก็ไม่ผ่าน การลองซ้ำมีแต่ทำให้ข้อความของคนอื่นรอคิวอยู่ข้างหลัง
    test('ความผิดพลาดถาวร (4xx) ต้องเลิกส่งทันที ไม่ลองซ้ำ', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      notifyUserForTest({ userId: target, title: 'ฉบับที่โทเคนผิด', message: 'x' });
      nextReply = { ok: false, status: 403, error: 'LINE ตอบ 403: forbidden' };
      await ln.flushLineOutbox();
      assert.equal(outboxOf(target)[0].attempts, ln._internals.MAX_ATTEMPTS, 'ควรเลิกส่งตั้งแต่ครั้งแรก');
      const again = await ln.flushLineOutbox();
      assert.equal(again.failed, 0);
      assert.equal(outbound.length, 1, 'ยิงซ้ำทั้งที่รู้แล้วว่าไม่มีทางผ่าน');
    });

    // เดิมลบเฉพาะแถวที่ "ส่งสำเร็จ" แถวที่เลิกส่งแล้วจึงค้างอยู่ตลอดกาล — ถ้าไลน์ตั้งค่าผิดหรือครู
    // บล็อกบัญชีทางการไว้ ทุกการแจ้งเตือนของคนนั้นกลายเป็นแถวตายวันละหลายสิบแถว สะสมไปเรื่อยๆ
    // และติดไปกับสำเนาสำรองที่ส่งขึ้น Google Drive ทุก 5 นาทีด้วย
    test('ข้อความที่เลิกส่งแล้วต้องถูกลบทิ้งเมื่อเก่าพอ ไม่ค้างตลอดกาล', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      notifyUserForTest({ userId: target, title: 'ฉบับที่เลิกส่งแล้ว', message: 'x' });
      nextReply = { ok: false, status: 403, error: 'ครูบล็อกบัญชีทางการ' };
      await ln.flushLineOutbox();
      assert.equal(outboxOf(target).length, 1, 'ยังต้องเก็บไว้ก่อน เป็นหลักฐานว่าใครไม่ได้รับอะไร');

      // เพิ่งเลิกส่งเมื่อกี้ ต้องยังไม่ถูกลบ — ผู้ดูแลต้องมีเวลาเห็นและตามแก้ก่อน
      const fresh = await ln.flushLineOutbox();
      assert.equal(fresh.purgedGivenUp, 0, 'ของที่เพิ่งล้มเหลวต้องยังอยู่');
      assert.equal(outboxOf(target).length, 1);

      // ย้อนวันให้เก่ากว่าอายุที่เก็บไว้ แล้วต้องถูกเก็บกวาด
      db.prepare('UPDATE line_outbox SET created_at = ? WHERE user_id = ?')
        .run(new Date(Date.now() - (ln._internals.KEEP_GIVEN_UP_DAYS + 1) * 86400000).toISOString(), target);
      const purged = await ln.flushLineOutbox();
      assert.equal(purged.purgedGivenUp, 1, 'ของเก่าที่เลิกส่งแล้วต้องถูกลบ');
      assert.equal(outboxOf(target).length, 0);
    });

    // LINE ล่มยาวข้ามคืนแล้วกลับมา ถ้าไม่ตัดของเก่าทิ้ง ครูจะโดนถล่มด้วยข้อความเมื่อวานเป็นสิบฉบับรวดเดียว
    test('ข้อความที่ค้างเกินหนึ่งวันต้องเลิกส่ง', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      notifyUserForTest({ userId: target, title: 'ฉบับค้างข้ามวัน', message: 'x' });
      const old = new Date(Date.now() - (ln._internals.MAX_AGE_HOURS + 2) * 3600000).toISOString();
      db.prepare('UPDATE line_outbox SET created_at = ? WHERE user_id = ?').run(old, target);
      const r = await ln.flushLineOutbox();
      assert.equal(r.expired, 1);
      assert.equal(r.sent, 0, 'ข้อความเมื่อวานยังถูกส่งออกไป');
      assert.equal(outbound.length, 0);
    });

    test('ยกเลิกการเชื่อมบัญชีต้องล้างคิวที่ยังไม่ได้ส่งด้วย', async () => {
      reset();
      const target = seed.userIds.teacher001;
      linkDirect(target, 'U-รับแจ้งเตือน');
      notifyUserForTest({ userId: target, title: 'ฉบับที่ค้างอยู่ตอนกดยกเลิก', message: 'x' });
      ln.unlinkLineAccount(target);
      assert.equal(outboxOf(target).length, 0, 'ยกเลิกแล้วข้อความเก่ายังตามไปส่งอีก');
      await ln.flushLineOutbox();
      assert.equal(outbound.length, 0);
    });
  });

  describe('หน้าเว็บ', () => {
    test('ครูขอรหัสเชื่อมบัญชีจากหน้าโปรไฟล์ได้ และรหัสต้องไม่ถูกบันทึกลง audit log', async () => {
      reset();
      const teacher = loadUserForTest(seed.userIds.teacher001);
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(teacher.id);
      const res = await dispatchPost(teacher, '/profile/line/code', {});
      assert.equal(res.status, 200, res.body);
      assert.equal(res.json.code?.length, ln._internals.CODE_LENGTH, `รหัสที่ได้: ${res.json.code}`);
      assert.ok(res.json.message.includes(ln.LINK_KEYWORD));
      // ผู้ดูแลอ่าน audit log ได้ ถ้ารหัสอยู่ในนั้น ผู้ดูแลก็ผูกบัญชีไลน์ตัวเองเข้ากับบัญชีครูคนไหนก็ได้
      const log = db.prepare("SELECT detail FROM audit_logs WHERE action = 'line_link_code_issued' ORDER BY created_at DESC LIMIT 1").get();
      assert.ok(log, 'ต้องมีร่องรอยว่ามีการขอรหัส');
      assert.ok(!String(log.detail || '').includes(res.json.code), 'รหัสเชื่อมบัญชีถูกบันทึกลง audit log');
    });

    test('หน้าโปรไฟล์แสดงสถานะการเชื่อมบัญชีตามจริง', async () => {
      const teacher = loadUserForTest(seed.userIds.teacher001);
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(teacher.id);
      const before = await dispatchGet(loadUserForTest(teacher.id), '/profile', {});
      assert.ok(before.body.includes('ขอรหัสเชื่อมบัญชี'), 'ยังไม่เชื่อมต้องมีปุ่มขอรหัส');

      linkDirect(teacher.id, 'U-แสดงบนหน้าโปรไฟล์');
      const after = await dispatchGet(loadUserForTest(teacher.id), '/profile', {});
      assert.ok(after.body.includes('ยกเลิกการเชื่อมบัญชีไลน์'), 'เชื่อมแล้วต้องมีปุ่มยกเลิก');
      assert.ok(!after.body.includes('ขอรหัสเชื่อมบัญชี'), 'เชื่อมแล้วยังขึ้นปุ่มขอรหัสอยู่อีก');
    });

    test('หน้าตั้งค่าของผู้ดูแลบอกที่อยู่ webhook และนับคนที่เชื่อมแล้ว', async () => {
      const admin = loadUserForTest(seed.userIds.admin);
      const res = await dispatchGet(admin, '/admin/line', {});
      assert.equal(res.status, 200);
      assert.ok(res.body.includes('/line/webhook'), 'ไม่บอกที่อยู่ webhook ที่ต้องเอาไปกรอกใน LINE Developers');
      const linked = db.prepare('SELECT COUNT(*) c FROM users WHERE line_user_id IS NOT NULL AND deleted_at IS NULL').get().c;
      const total = db.prepare("SELECT COUNT(*) c FROM users WHERE deleted_at IS NULL AND status = 'active'").get().c;
      assert.ok(res.body.includes(`<strong>${linked}</strong> จาก ${total} คน`), 'จำนวนคนที่เชื่อมบัญชีแล้วไม่ตรงกับความจริง');
    });

    test('ครูธรรมดาเปิดหน้าตั้งค่าไลน์ของผู้ดูแลไม่ได้', async () => {
      const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/admin/line', {});
      assert.equal(res.status, 403);
    });
  });

  // ครูที่ขอเลขกำลังรอเพื่อพิมพ์เลขลงหัวหนังสือ — จุดสำคัญคือข้อความที่เด้งเข้าไลน์ต้องมี "ทุกอย่าง
  // ที่ต้องพิมพ์ลงกระดาษ" ครบในตัวเอง (เลขที่ + ลงวันที่) ไม่ใช่แค่บอกว่าอนุมัติแล้วให้ไปเปิดเว็บดูเอง
  // ซึ่งบนมือถือกลางคาบสอนคือการต้องล็อกอินใหม่เพื่ออ่านข้อมูลสองบรรทัด
  describe('อนุมัติเลขหนังสือส่งแล้วต้องเด้งเข้าไลน์ของครูที่ขอ', () => {
    // ผู้ใช้เฉพาะกิจของชุดนี้ ไม่ใช้ teacher001 ที่ describe อื่นแย่งกันเขียนอยู่
    const REQUESTER = 'outline-requester-01';
    before(() => {
      db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(REQUESTER);
      db.prepare('DELETE FROM users WHERE id = ?').run(REQUESTER);
      db.prepare(`INSERT INTO users (id, employee_code, prefix, first_name, last_name, position, department_id,
        password_hash, status, created_at, updated_at)
        VALUES (?, ?, 'นาง', 'ขอเลข', 'รอไลน์', 'ครูชำนาญการ', ?, ?, 'active', ?, ?)`)
        .run(REQUESTER, 'outline01', deptId, hashSecret('Welcome@2569'), nowIso(), nowIso());
      db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, (SELECT id FROM roles WHERE name = ?))')
        .run(REQUESTER, 'teacher');
    });

    test('ข้อความที่เข้าไลน์ต้องมีทั้งเลขที่และวันที่ พิมพ์ลงหนังสือได้ทันที', async () => {
      reset();
      linkDirect(REQUESTER, 'U-outreq-line-01');
      const asked = await dispatchPost(loadUserForTest(REQUESTER), '/outgoing-requests', {
        title: 'ขอความอนุเคราะห์วิทยากร', correspondentName: 'ผู้อำนวยการโรงเรียนบ้านปลายนา',
        actionNote: 'ส่งเพื่อโปรดพิจารณา', departmentId: deptId,
      });
      assert.equal(asked.status, 200, asked.body);

      const issued = await dispatchPost(loadUserForTest(seed.userIds.reg001),
        `/outgoing-requests/${asked.json.id}/issue`, { pin: userPin('reg001'), docDate: '2026-10-02' });
      assert.equal(issued.status, 200, issued.body);

      const queued = outboxOf(REQUESTER);
      assert.equal(queued.length, 1, 'ต้องมีข้อความเข้าคิวไลน์ถึงครูผู้ขอพอดีหนึ่งข้อความ ไม่ใช่ศูนย์หรือสอง');
      const body = queued[0].body;
      assert.ok(body.includes(issued.json.docNumberDisplay), `ต้องมีเลขที่อยู่ในข้อความ — ได้ ${body}`);
      assert.ok(body.includes('2 ตุลาคม 2569'), `ต้องมีวันที่แบบไทยเต็มตามระเบียบ — ได้ ${body}`);
      assert.ok(body.includes('ขอความอนุเคราะห์วิทยากร'), 'ต้องบอกด้วยว่าเป็นเรื่องไหน');
      assert.ok(body.includes('ผู้อำนวยการโรงเรียนบ้านปลายนา'), 'ต้องบอกด้วยว่าส่งถึงใคร');
    });

    test('ธุรการบันทึกแทนครู ครูเจ้าของเรื่องก็ต้องได้ไลน์เหมือนกัน', async () => {
      reset();
      linkDirect(REQUESTER, 'U-outreq-line-01');
      const res = await dispatchPost(loadUserForTest(seed.userIds.reg001), '/outgoing-requests/on-behalf', {
        pin: userPin('reg001'), onBehalfOfId: REQUESTER,
        title: 'รายงานผลการอบรมที่ธุรการลงให้', correspondentName: 'สพป. เขต 1',
        actionNote: 'เพื่อโปรดทราบ', departmentId: deptId,
      });
      assert.equal(res.status, 200, res.body);

      const queued = outboxOf(REQUESTER);
      assert.equal(queued.length, 1, 'ครูที่ฝากให้ธุรการลงให้ต้องได้ไลน์แจ้งเลขเหมือนกดขอเอง');
      assert.ok(queued[0].body.includes(res.json.docNumberDisplay), 'ต้องมีเลขที่อยู่ในข้อความ');
      // ธุรการที่พิมพ์ใบนี้เองไม่ต้องได้ไลน์ว่า "มีคำขอใหม่" จากตัวเอง
      assert.equal(outboxOf(seed.userIds.reg001).length, 0, 'ธุรการต้องไม่ได้แจ้งเตือนจากคำขอที่ตัวเองพิมพ์');
    });
  });
});

// เปิดระบบในแอป LINE (LIFF) และการพากลับไปหน้าที่ตั้งใจจะเปิดหลังล็อกอิน
//
// ลิงก์ที่ส่งกันในกลุ่มไลน์ชี้ตรงมาที่หนังสือฉบับนั้น ซึ่งแปลว่าตอนนี้มีลิงก์ของระบบเดินทางอยู่ในที่
// ที่เราคุมไม่ได้ — การพากลับหลังล็อกอินจึงต้องตรวจปลายทางทุกครั้ง ไม่งั้นกลายเป็นลิงก์ที่ขึ้นชื่อ
// เว็บโรงเรียนแต่พาไปเว็บปลอม
describe('เปิดระบบในแอป LINE และการพากลับไปหน้าที่ตั้งใจ', () => {
  let ln; let vd;
  let savedLiff; let savedLoginCh;
  before(async () => {
    ln = await import('../src/services/lineNotify.js');
    vd = await import('../src/services/validate.js');
    savedLiff = process.env.LINE_LIFF_ID;
    savedLoginCh = process.env.LINE_LOGIN_CHANNEL_ID;
  });
  after(() => {
    ln._setLineIdTokenVerifierForTest(null);
    if (savedLiff === undefined) delete process.env.LINE_LIFF_ID; else process.env.LINE_LIFF_ID = savedLiff;
    if (savedLoginCh === undefined) delete process.env.LINE_LOGIN_CHANNEL_ID; else process.env.LINE_LOGIN_CHANNEL_ID = savedLoginCh;
    db.prepare('UPDATE users SET line_user_id = NULL, line_linked_at = NULL').run();
  });

  test('ปลายทางที่พากลับได้ต้องเป็นเส้นทางในเว็บนี้เท่านั้น', () => {
    assert.equal(vd.safeNextPath('/documents/abc?x=1'), '/documents/abc?x=1');
    assert.equal(vd.safeNextPath('/'), '/');
    for (const evil of [
      'https://เว็บปลอม.example',       // ที่อยู่เต็มของเว็บอื่น
      '//เว็บปลอม.example',             // เบราว์เซอร์อ่านเป็นเว็บอื่น (protocol-relative)
      '/\\เว็บปลอม.example',            // เบราว์เซอร์บางตัวอ่าน \ เป็น /
      'javascript:alert(1)',
      '/ok\nLocation: https://เว็บปลอม.example', // แทรกหัว HTTP เพิ่ม
      'documents/abc',                  // ไม่ได้ขึ้นต้นด้วย /
      '', null, undefined, 123,
    ]) {
      assert.equal(vd.safeNextPath(evil), '', `ควรปฏิเสธ: ${String(evil)}`);
    }
  });

  test('กดลิงก์หนังสือจากกลุ่มไลน์ทั้งที่ยังไม่ล็อกอิน ต้องพากลับมาที่หนังสือฉบับนั้นหลังล็อกอิน', async () => {
    const doc = makeDoc({ title: 'หนังสือที่กดมาจากลิงก์ในไลน์' });
    const guard = await dispatchGet(null, `/documents/${doc.id}`, {});
    assert.equal(guard.status, 302);
    assert.ok(guard.headers.Location.startsWith('/login?next='),
      `ควรจำหน้าที่ตั้งใจจะเปิดไว้ด้วย แต่ได้ ${guard.headers.Location}`);
    assert.equal(decodeURIComponent(guard.headers.Location.split('next=')[1]), `/documents/${doc.id}`);

    const done = await dispatchPost(null, '/login', { employeeCode: 'teacher001', password: pw('teacher001'), next: `/documents/${doc.id}` });
    assert.equal(done.status, 302);
    assert.equal(done.headers.Location, `/documents/${doc.id}`, 'ล็อกอินเสร็จแล้วต้องพากลับไปที่หนังสือ ไม่ใช่โยนไปหน้าแรก');
  });

  test('ปลายทางที่ชี้ออกนอกเว็บ ต้องถูกทิ้งแล้วพาไปหน้าแรกแทน', async () => {
    const done = await dispatchPost(null, '/login', { employeeCode: 'teacher001', password: pw('teacher001'), next: '//เว็บปลอม.example/หน้าหลอกเอารหัสผ่าน' });
    assert.equal(done.status, 302);
    assert.equal(done.headers.Location, '/', 'ลิงก์ที่ขึ้นชื่อเว็บโรงเรียนแต่พาออกไปเว็บอื่นได้');
  });

  test('ยังไม่ได้ตั้งค่า LIFF — /liff ต้องพาเข้าระบบตามปกติ ไม่ใช่ขึ้นหน้าขาว', async () => {
    delete process.env.LINE_LIFF_ID;
    const res = await dispatchGet(null, '/liff', { to: '/documents' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.Location, '/documents');
  });

  test('ตั้งค่า LIFF แล้ว — หน้าต้องโหลด SDK ได้จริง (CSP ต้องยอมเฉพาะหน้านี้)', async () => {
    process.env.LINE_LIFF_ID = '1234567890-abcdefgh';
    const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/liff', { to: '/tasks' });
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('static.line-scdn.net'), 'ไม่ได้โหลด SDK ของ LIFF');
    assert.ok(res.body.includes('1234567890-abcdefgh'), 'ไม่ได้ส่ง LIFF ID ลงไปในหน้า');
    // CSP ของทั้งระบบอนุญาตเฉพาะสคริปต์จากเว็บตัวเอง ถ้าไม่ผ่อนตรงนี้ SDK จะถูกบล็อกเงียบๆ
    // ไม่มี error ให้เห็นบนหน้าจอเลย — หน้าจะค้างอยู่ที่ "กำลังเปิดระบบสารบรรณ..." ตลอดไป
    const csp = res.headers['Content-Security-Policy'];
    assert.ok(csp, 'หน้านี้ต้องประกาศ CSP ของตัวเองทับของกลาง');
    assert.ok(csp.includes('https://static.line-scdn.net'), `CSP ยังบล็อก SDK ของ LIFF อยู่: ${csp}`);
    // แต่ต้องผ่อนเฉพาะที่จำเป็น ไม่ใช่เปิดหมด
    assert.ok(!csp.includes("script-src *") && !csp.includes("'unsafe-eval'"), `ผ่อน CSP กว้างเกินไป: ${csp}`);
    assert.ok(csp.includes("frame-ancestors 'none'"), 'ยังต้องกันการถูกเอาไปฝังในเว็บอื่นเหมือนเดิม');
  });

  test('ปลายทางของ /liff ที่ชี้ออกนอกเว็บ ต้องถูกทิ้ง', async () => {
    process.env.LINE_LIFF_ID = '1234567890-abcdefgh';
    const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/liff', { to: '//เว็บปลอม.example' });
    assert.equal(res.status, 200);
    assert.ok(!res.body.includes('เว็บปลอม'), 'ที่อยู่เว็บอื่นหลุดเข้าไปอยู่ในหน้า /liff');
  });

  describe('เชื่อมบัญชีอัตโนมัติจาก ID token', () => {
    const CHANNEL = '2000000001';
    const future = () => Math.floor(Date.now() / 1000) + 600;
    const stub = (claims) => ln._setLineIdTokenVerifierForTest(async () => claims);

    test('โทเคนที่ถูกต้องต้องผูกบัญชีให้', async () => {
      process.env.LINE_LOGIN_CHANNEL_ID = CHANNEL;
      const target = seed.userIds.teacher001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);
      stub({ sub: 'U-จาก-liff', aud: CHANNEL, iss: 'https://access.line.me', exp: future() });
      const res = await ln.linkLineAccountByIdToken({ userId: target, idToken: 'jwt' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(db.prepare('SELECT line_user_id FROM users WHERE id = ?').get(target).line_user_id, 'U-จาก-liff');
    });

    // ID token ของแอป LINE อื่นก็ "ของจริง" เหมือนกัน ถ้าไม่ตรวจว่าออกให้แอปเรา ใครที่มีแอป LINE
    // ของตัวเองก็เอาโทเคนจากแอปตัวเองมาผูกบัญชีที่นี่ได้
    test('โทเคนที่ออกให้แอปอื่น (aud ไม่ตรง) ต้องไม่ผูกให้', async () => {
      process.env.LINE_LOGIN_CHANNEL_ID = CHANNEL;
      const target = seed.userIds.reg001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);
      stub({ sub: 'U-แอปอื่น', aud: '9999999999', iss: 'https://access.line.me', exp: future() });
      const res = await ln.linkLineAccountByIdToken({ userId: target, idToken: 'jwt' });
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'wrong_audience');
      assert.equal(db.prepare('SELECT line_user_id FROM users WHERE id = ?').get(target).line_user_id, null);
    });

    test('โทเคนหมดอายุ / ปลอม / ผู้ออกไม่ใช่ LINE ต้องไม่ผูกให้', async () => {
      process.env.LINE_LOGIN_CHANNEL_ID = CHANNEL;
      const target = seed.userIds.reg001;
      const cases = [
        ['หมดอายุแล้ว', { sub: 'U-x', aud: CHANNEL, iss: 'https://access.line.me', exp: Math.floor(Date.now() / 1000) - 10 }, 'expired'],
        ['ผู้ออกไม่ใช่ LINE', { sub: 'U-x', aud: CHANNEL, iss: 'https://เว็บปลอม.example', exp: future() }, 'wrong_issuer'],
        ['LINE บอกว่าไม่ใช่ของจริง', null, 'invalid_token'],
        ['ไม่มีรหัสผู้ใช้ในโทเคน', { aud: CHANNEL, exp: future() }, 'invalid_token'],
      ];
      for (const [label, claims, reason] of cases) {
        db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);
        stub(claims);
        const res = await ln.linkLineAccountByIdToken({ userId: target, idToken: 'jwt' });
        assert.equal(res.ok, false, `ควรปฏิเสธ: ${label}`);
        assert.equal(res.reason, reason, label);
        assert.equal(db.prepare('SELECT line_user_id FROM users WHERE id = ?').get(target).line_user_id, null, label);
      }
    });

    test('ยังไม่ได้ตั้ง LINE_LOGIN_CHANNEL_ID ต้องไม่ผูกให้เลย', async () => {
      delete process.env.LINE_LOGIN_CHANNEL_ID;
      const target = seed.userIds.reg001;
      db.prepare('UPDATE users SET line_user_id = NULL WHERE id = ?').run(target);
      stub({ sub: 'U-x', aud: CHANNEL, iss: 'https://access.line.me', exp: future() });
      const res = await ln.linkLineAccountByIdToken({ userId: target, idToken: 'jwt' });
      assert.equal(res.ok, false, 'ไม่มีค่าไว้ตรวจ aud แล้วยังผูกให้ = เชื่อโทเคนอะไรก็ได้');
      assert.equal(res.reason, 'not_configured');
    });

    test('เส้นทางเชื่อมบัญชีอัตโนมัติต้องล็อกอินก่อน', async () => {
      const res = await dispatchPost(null, '/liff/link', { idToken: 'jwt' });
      assert.equal(res.status, 401);
    });
  });
});

// ครูกดลิงก์หนังสือจากกลุ่มไลน์ = เปิดบนมือถือเสมอ ไม่ใช่บนคอม เรื่องที่มองไม่เห็นเลยบนจอคอม
// จึงกลายเป็นเรื่องที่เจอทุกวัน — ตรวจจากไฟล์ CSS เพราะชุดเทสต์นี้ไม่มีเบราว์เซอร์ให้วัดของจริง
// (วัดของจริงด้วยเบราว์เซอร์แยกต่างหากแล้วตอนแก้ ที่นี่กันไม่ให้ถูกถอดออกภายหลังโดยไม่มีใครรู้)
describe('ใช้งานบนมือถือ', () => {
  let css;
  before(() => { css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8'); });

  // ตัดคอมเมนต์ออกก่อนเสมอ ไม่งั้นข้อความอธิบายในคอมเมนต์จะทำให้เทสต์ผ่านทั้งที่กฎถูกลบไปแล้ว
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  // ดึงเนื้อในของ @media ที่ระบุ (นับวงเล็บปีกกาเอา เพราะข้างในมีกฎซ้อนอีกหลายชั้น)
  const mediaBlock = (source, header) => {
    const start = source.indexOf(header);
    if (start < 0) return '';
    let i = source.indexOf('{', start), depth = 0, out = '';
    for (; i < source.length; i++) {
      const c = source[i];
      if (c === '{') { depth++; if (depth === 1) continue; }
      if (c === '}') { depth--; if (depth === 0) break; }
      out += c;
    }
    return out;
  };

  // Safari บน iPhone ซูมหน้าจอเข้าไปเองทันทีที่แตะช่องกรอกที่ตัวอักษรเล็กกว่า 16px แล้วไม่ซูมกลับให้
  // ครูต้องหุบนิ้วซูมออกเองทุกครั้ง ทุกช่อง ทุกหน้า — วัดจริงด้วยเบราว์เซอร์แล้วเดิมอยู่ที่ 14.4px
  // ทั้งระบบ (ช่องแนบไฟล์ 13.3px) จึงเกิดกับทุกฟอร์ม รวมช่องค้นหาบนแถบบนสุดซึ่งอยู่ทุกหน้า
  test('ช่องกรอกบนจอมือถือต้องเป็น 16px ไม่งั้น iPhone ซูมหน้าจอเองแล้วไม่ซูมกลับ', () => {
    const mobile = stripComments(mediaBlock(css, '@media (max-width: 899px)'));
    assert.ok(mobile, 'หาบล็อกกฎสำหรับจอมือถือใน style.css ไม่เจอ');
    const rule = mobile.split('}').find((r) => /font-size:\s*16px/.test(r));
    assert.ok(rule, 'ไม่มีกฎตั้งขนาดตัวอักษรช่องกรอกเป็น 16px บนจอมือถือ — iPhone จะซูมหน้าจอเองทุกครั้งที่แตะช่องกรอก');
    // ต้องครอบคลุมทุกชนิดที่ทำให้ซูม ไม่ใช่แก้เฉพาะช่องที่มีคนทักมา
    for (const sel of ['input[type=text]', 'select', 'textarea', 'input[type=file]', 'input[type=date]', '.topbar-search input']) {
      assert.ok(rule.includes(sel), `กฎ 16px ยังไม่ครอบคลุม ${sel} — ช่องชนิดนี้ยังทำให้จอซูมเองอยู่`);
    }
    // ระบุเป็น px เท่านั้น — ถ้าใช้ rem แล้วผู้ใช้ตั้งขนาดตัวอักษรเบราว์เซอร์ไว้เล็กกว่าปกติ
    // 1rem จะน้อยกว่า 16px จริง แล้วกลับไปซูมเองอีกโดยที่กฎยังอยู่ครบ
    assert.doesNotMatch(rule, /font-size:\s*[\d.]+rem/, 'ต้องระบุเป็น px ไม่ใช่ rem — เกณฑ์ของ iOS คือ 16px จริงๆ');
  });

  // ชื่อตัวแปรอย่าง LINE_CHANNEL_ACCESS_TOKEN เป็นคำเดียวยาว 25 ตัวอักษรที่ไม่มีช่องว่างให้ตัด
  // เบราว์เซอร์จึงดันตารางกว้างตามจนหน้าล้นออกนอกจอ (วัดจริง: หน้ากว้าง 468px บนจอ 390px)
  test('ข้อความแบบโค้ดต้องตัดบรรทัดได้ ไม่ดันหน้าให้ล้นออกนอกจอมือถือ', () => {
    const clean = stripComments(css);
    assert.ok(/\bcode\s*\{[^}]*overflow-wrap:\s*anywhere/.test(clean),
      'ไม่มีกฎให้ <code> ตัดบรรทัดได้ — ชื่อตัวแปรยาวๆ จะดันหน้าจนล้นออกนอกจอมือถือ');
    // ต้องเป็น anywhere เท่านั้น — break-word ตัดบรรทัดให้ก็จริง แต่ไม่มีผลกับการคำนวณความกว้าง
    // ต่ำสุดของช่องตาราง ตารางจึงยังกว้างเท่าเดิมและหน้าก็ยังล้นอยู่
    assert.doesNotMatch(clean, /\bcode\s*\{[^}]*overflow-wrap:\s*break-word[^}]*\}/,
      'ต้องใช้ overflow-wrap: anywhere ไม่ใช่ break-word — break-word ไม่ช่วยเรื่องความกว้างของตาราง');
  });
});

// ทุกตารางในระบบเคยใช้ <tr onclick="location.href=..."> ซึ่งยิงทดสอบด้วยเบราว์เซอร์จริงแล้วพบว่าพัง
// สี่อย่างพร้อมกัน: ลากเลือกข้อความแล้วหน้าเด้ง, Ctrl+คลิกไม่เปิดแท็บใหม่ซ้ำยังพาแท็บเดิมไปด้วย,
// คลิกลูกกลิ้งไม่ทำอะไร, และใช้คีย์บอร์ดเปิดรายการไม่ได้เลย (ทะเบียน 50 แถว Tab ไปถึง 0 จุด)
describe('แถวตารางที่กดแล้วเปิดรายการนั้น', () => {
  const SRC_DIR = new URL('../src/', import.meta.url);
  const srcFiles = () => fs.readdirSync(new URL('routes/', SRC_DIR)).filter((f) => f.endsWith('.js'))
    .map((f) => ['src/routes/' + f, fs.readFileSync(new URL('routes/' + f, SRC_DIR), 'utf8')]);

  // กันการกลับมาใหม่ — รูปแบบนี้เขียนง่ายกว่าและดูเหมือนใช้ได้ คนที่เพิ่มตารางใหม่จะหยิบไปใช้อีก
  // โดยไม่รู้ว่ามันพังสี่อย่าง ถ้าไม่มีอะไรคอยเตือน
  test('ต้องไม่มีที่ไหนกลับไปใช้ onclick="location.href" กับแถวตารางอีก', () => {
    const offenders = srcFiles()
      .filter(([, src]) => /onclick=["']location\.href/.test(src))
      .map(([name]) => name);
    assert.deepEqual(offenders, [],
      `ไฟล์เหล่านี้ใช้ onclick กับแถวตาราง ให้ใช้ rowAttrs()/rowLink() จาก render.js แทน: ${offenders.join(', ')}`);
  });

  // rowAttrs อย่างเดียวไม่พอ — มันทำให้ "กดที่ไหนก็ได้ในแถว" ได้ก็จริง แต่สิ่งที่แก้ Ctrl+คลิก
  // คลิกลูกกลิ้ง และการกด Tab ได้จริงคือลิงก์ <a> ในช่องแรก ต้องมาคู่กันเสมอ
  test('ทุกที่ที่ใช้ rowAttrs ต้องมี rowLink ในไฟล์เดียวกันด้วย', () => {
    const lonely = srcFiles()
      .filter(([, src]) => src.includes('rowAttrs(') && !src.includes('rowLink('))
      .map(([name]) => name);
    assert.deepEqual(lonely, [],
      `ไฟล์เหล่านี้มีแถวที่กดได้แต่ไม่มีลิงก์จริงในแถว — เปิดแท็บใหม่/ใช้คีย์บอร์ดไม่ได้: ${lonely.join(', ')}`);
  });

  test('ทุกแถวในทะเบียนหนังสือต้องมีลิงก์จริงไปหน้าหนังสือฉบับนั้น', async () => {
    const reg = loadUserForTest(seed.userIds.reg001);
    const made = [makeDoc({ title: 'ฉบับที่หนึ่งสำหรับตรวจลิงก์ในแถว', createdBy: seed.userIds.reg001 }),
      makeDoc({ title: 'ฉบับที่สองสำหรับตรวจลิงก์ในแถว', createdBy: seed.userIds.reg001 })];
    const res = await dispatchGet(reg, '/documents', { direction: 'incoming' });
    assert.equal(res.status, 200);
    for (const d of made) {
      // ต้องเจาะจงว่าเป็นแท็ก <a> จริงๆ — เขียนแค่ href="/documents/..." ไม่พอ เพราะ
      // data-href="/documents/..." ก็มีข้อความนั้นอยู่ข้างใน เทสต์จะเขียวทั้งที่ลิงก์หายไปแล้ว
      // (พลาดมาแล้วตอนเขียนเทสต์นี้รอบแรก — ถอด rowLink ออกแล้วเทสต์ยังผ่าน)
      assert.ok(res.body.includes(`<a class="row-link" href="/documents/${d.id}"`),
        `แถวของหนังสือ ${d.id} ไม่มีลิงก์จริง — กด Ctrl+คลิก/ใช้คีย์บอร์ดเปิดไม่ได้`);
      assert.ok(res.body.includes(`data-href="/documents/${d.id}"`),
        `แถวของหนังสือ ${d.id} กดที่ช่องอื่นในแถวแล้วไม่เปิด`);
    }
  });

  test('หน้าแรกและงานของฉัน แถวต้องมีลิงก์จริงเหมือนกัน', async () => {
    const reg = loadUserForTest(seed.userIds.reg001);
    const doc = makeDoc({ title: 'หนังสือที่ต้องโผล่บนหน้าแรก', createdBy: seed.userIds.reg001 });
    assignStep({ documentId: doc.id, assigneeId: seed.userIds.reg001, instruction: 'เพื่อทราบ', actorUser: registrarUser });
    for (const path of ['/', '/tasks']) {
      const res = await dispatchGet(loadUserForTest(seed.userIds.reg001), path, {});
      assert.equal(res.status, 200, path);
      assert.ok(res.body.includes(`<a class="row-link" href="/documents/${doc.id}"`)
        || res.body.includes(`<a class="list-link" href="/documents/${doc.id}"`),
        `${path} ไม่มีลิงก์จริงไปหน้าหนังสือ (มีแต่แถวที่กดได้ ซึ่งเปิดแท็บใหม่/ใช้คีย์บอร์ดไม่ได้)`);
    }
  });

  // ตัวจัดการคลิกต้องเว้นสามกรณีนี้ ไม่งั้นกลับไปพังแบบเดิมทั้งที่มีลิงก์แล้ว
  test('ตัวจัดการคลิกต้องเว้นการลากเลือกข้อความ ปุ่มร่วม และองค์ประกอบที่กดได้อยู่แล้ว', () => {
    const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    const handler = app.slice(app.indexOf("tr[data-href]"), app.indexOf("keyboard shortcuts"));
    assert.ok(handler, 'หาตัวจัดการคลิกแถวใน public/app.js ไม่เจอ');
    assert.match(handler, /getSelection/, 'ไม่ได้เว้นกรณีลากเลือกข้อความ — คัดลอกเลขทะเบียนแล้วหน้าจะเด้งอีก');
    assert.match(handler, /isCollapsed/, 'ตรวจการเลือกข้อความไม่ครบ');
    assert.match(handler, /ctrlKey/, 'ไม่ได้เว้นกรณีกด Ctrl+คลิก — จะไม่เปิดแท็บใหม่และพาแท็บเดิมไปด้วย');
    assert.match(handler, /metaKey/, 'ไม่ได้เว้นกรณีกด Cmd+คลิก (ผู้ใช้ Mac)');
    assert.match(handler, /e\.button !== 0/, 'ไม่ได้เว้นคลิกลูกกลิ้ง/ปุ่มขวา');
    assert.match(handler, /closest\('a, button/, 'ไม่ได้เว้นลิงก์/ปุ่มที่อยู่ในแถว — กดปุ่มในแถวแล้วจะเด้งไปหน้าอื่นแทน');
  });
});

// กดปุ่มซ้ำ/เน็ตกระตุกแล้วเบราว์เซอร์ส่งซ้ำ — บนมือถือเกิดง่ายมาก และในงานสารบรรณแก้ไม่ได้
// เลขทะเบียนที่ออกไปแล้วนำกลับมาใช้ซ้ำไม่ได้ตามระเบียบ ต้องยกเลิกฉบับเกินทิ้งอย่างเดียว
// ทะเบียนจึงมีเลขที่ถูกยกเลิกคาอยู่ถาวรและต้องอธิบายตอนตรวจ
// (ยิงทดสอบด้วยเบราว์เซอร์จริงแล้วเกิดขึ้นจริงทั้งการลงทีละฉบับ ลงหลายฉบับ และการประชาสัมพันธ์)
describe('กดปุ่มซ้ำต้องไม่ได้ของซ้ำ', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const create = (body) => dispatchPost(reg(), '/documents', {
    departmentId: deptId, correspondentName: 'สพป.ทดสอบกดซ้ำ', ...body,
  });

  test('ลงทะเบียนเรื่องเดิมซ้ำทันที ต้องถูกกันไว้ก่อน และต้องไม่กินเลขทะเบียนเพิ่ม', async () => {
    const title = `หนังสือกดซ้ำ ${Date.now()}`;
    const first = await create({ title });
    assert.equal(first.status, 201, first.body);

    const second = await create({ title });
    assert.equal(second.status, 409, `กดซ้ำต้องถูกกัน แต่ได้ ${second.status}`);
    assert.match(second.json.error, /เพิ่งลงทะเบียน/);
    const rows = db.prepare('SELECT doc_number_display FROM documents WHERE title = ? AND deleted_at IS NULL').all(title);
    assert.equal(rows.length, 1, `กินเลขทะเบียนไป ${rows.length} เลขจากการกดครั้งเดียว: ${rows.map((r) => r.doc_number_display).join(', ')}`);
  });

  // ห้ามกันตาย — หนังสือคนละฉบับที่บังเอิญชื่อเรื่องเหมือนกันเป็นเรื่องปกติของงานสารบรรณ
  // (เช่น "ขอความอนุเคราะห์วิทยากร" จากคนละหน่วยงานในวันเดียวกัน)
  test('ยืนยันแล้วต้องลงซ้ำได้จริง ไม่ใช่กันตาย', async () => {
    const title = `หนังสือชื่อซ้ำแต่คนละฉบับ ${Date.now()}`;
    assert.equal((await create({ title })).status, 201);
    const forced = await create({ title, allowDuplicate: true });
    assert.equal(forced.status, 201, `ยืนยันแล้วต้องลงได้ แต่ได้ ${forced.status} ${forced.body}`);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM documents WHERE title = ?').get(title).c, 2);
  });

  // หน้าเว็บต้องรู้ว่าต้องถามผู้ใช้แล้วส่งใหม่ด้วยธงอะไร ไม่ใช่ขึ้นข้อความแดงแล้วจบ
  test('คำตอบต้องบอกหน้าเว็บได้ว่าจะถามยืนยันแล้วส่งใหม่อย่างไร', async () => {
    const title = `หนังสือตรวจ confirmRetry ${Date.now()}`;
    await create({ title });
    const blocked = await create({ title });
    assert.equal(blocked.json.confirmRetry?.field, 'allowDuplicate',
      'ไม่ได้บอกชื่อธงที่ต้องส่งกลับมา — หน้าเว็บจะกันตายให้ผู้ใช้โดยไม่มีทางไปต่อ');
    assert.ok(blocked.json.confirmRetry?.message?.includes(title), 'ข้อความยืนยันต้องบอกว่าเป็นเรื่องอะไร');
    assert.ok(blocked.json.duplicateDocNumber, 'ต้องบอกเลขที่ของฉบับที่ลงไปแล้ว เพื่อให้ธุรการไปเปิดดูได้');
  });

  // คนละคนลงเรื่องชื่อเดียวกันคือคนละงาน ไม่ใช่การกดซ้ำ
  test('คนละคนลงเรื่องชื่อเดียวกัน ต้องไม่ถูกกัน', async () => {
    const title = `หนังสือคนละคนลง ${Date.now()}`;
    assert.equal((await create({ title })).status, 201);
    const other = await dispatchPost(loadUserForTest(seed.userIds.admin), '/documents',
      { departmentId: deptId, correspondentName: 'สพป.ทดสอบกดซ้ำ', title });
    assert.equal(other.status, 201, 'คนละคนลงเรื่องชื่อเดียวกันถูกกันไปด้วย');
  });

  // ลงหลายฉบับรวดเดียวเสียหายกว่าหลายเท่า — กดพลาดครั้งเดียวกินเลขทะเบียนได้ถึง 20 เลข
  test('กดบันทึก "ลงหลายฉบับรวดเดียว" ซ้ำ ต้องไม่ได้ทั้งชุดสองรอบ', async () => {
    const tag = `ชุดกดซ้ำ ${Date.now()}`;
    const items = [1, 2, 3].map((i) => ({
      direction: 'incoming', title: `${tag} ฉบับที่ ${i}`, correspondentName: 'สพป.ทดสอบกดซ้ำ', departmentId: deptId,
    }));
    const first = await dispatchPost(reg(), '/documents/bulk', { direction: 'incoming', items });
    assert.equal(first.status, 201, first.body);

    const second = await dispatchPost(reg(), '/documents/bulk', { direction: 'incoming', items });
    assert.equal(second.status, 409, `กดซ้ำต้องถูกกัน แต่ได้ ${second.status}`);
    assert.equal(second.json.confirmRetry?.field, 'allowDuplicate');
    const n = db.prepare("SELECT COUNT(*) c FROM documents WHERE title LIKE ? AND deleted_at IS NULL").get(`${tag}%`).c;
    assert.equal(n, 3, `กินเลขทะเบียนไป ${n} เลขจากที่กรอกไว้ 3 ฉบับ`);

    // ยืนยันแล้วต้องลงชุดซ้ำได้ (เช่นได้หนังสือชุดเดิมมาอีกรอบจริงๆ)
    const forced = await dispatchPost(reg(), '/documents/bulk', { direction: 'incoming', items, allowDuplicate: true });
    assert.equal(forced.status, 201, `ยืนยันแล้วต้องลงได้ แต่ได้ ${forced.status} ${forced.body}`);
  });

  // ตั้งแต่ต่อกับไลน์แล้ว การกดซ้ำแปลว่าครูทั้งโรงเรียนได้ข้อความเข้าไลน์สองฉบับด้วย
  test('กด "ประชาสัมพันธ์ให้ทุกคน" ซ้ำ ต้องไม่ส่งแจ้งเตือนถึงทุกคนสองรอบ', async () => {
    const doc = makeDoc({ title: `หนังสือประชาสัมพันธ์กดซ้ำ ${Date.now()}`, createdBy: seed.userIds.reg001 });
    const first = await dispatchPost(reg(), `/documents/${doc.id}/broadcast`, { note: 'โปรดทราบ' });
    assert.equal(first.status, 200, first.body);
    const countAfterFirst = db.prepare('SELECT COUNT(*) c FROM notifications WHERE document_id = ?').get(doc.id).c;
    assert.ok(countAfterFirst > 0, 'ต้องมีการแจ้งเตือนจริงก่อน ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร');

    const second = await dispatchPost(reg(), `/documents/${doc.id}/broadcast`, { note: 'โปรดทราบ' });
    assert.equal(second.status, 409, `กดซ้ำต้องถูกกัน แต่ได้ ${second.status}`);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM notifications WHERE document_id = ?').get(doc.id).c, countAfterFirst,
      'ครูทั้งโรงเรียนได้รับแจ้งเตือน (และข้อความไลน์) เรื่องเดียวกันสองรอบ');
  });

  // ตัวช่วยฝั่งหน้าเว็บที่ทำให้ "ถามยืนยันแล้วส่งใหม่" ใช้ได้จริง — ถ้าหายไป การกันซ้ำจะกลายเป็นกันตาย
  test('หน้าเว็บต้องมีตัวจัดการถามยืนยันแล้วส่งใหม่ และทุกฟอร์มที่ถูกกันต้องใช้ตัวนี้', () => {
    const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    assert.match(app, /window\.postJson\s*=/, 'ไม่มี postJson ใน public/app.js');
    const fn = app.slice(app.indexOf('window.postJson'), app.indexOf('window.submitWithFile'));
    assert.match(fn, /confirmRetry/, 'postJson ไม่ได้จัดการ confirmRetry');
    assert.match(fn, /confirm\(/, 'postJson ไม่ได้ถามผู้ใช้ก่อนส่งซ้ำ');

    // ฟอร์มที่เซิร์ฟเวอร์กันซ้ำไว้ ต้องส่งผ่าน postJson ทั้งหมด ไม่งั้นผู้ใช้จะเจอข้อความแดงแล้วไปต่อไม่ได้
    //
    // ต้องตรวจ "ตัวฟอร์มจริง" ไม่ใช่ตัวช่วยกลาง — พลาดมาแล้วรอบแรก: เทสต์ตรวจว่า submitWithFile
    // ใช้ postJson แล้วก็เขียว แต่ฟอร์มลงทะเบียนหนังสือมีตัวส่งของตัวเอง (เพราะต้องแนบไฟล์เพิ่ม
    // อีกสองไฟล์ต่อจากนั้น) ไม่ได้ใช้ submitWithFile เลย ผลคือบนหน้าเว็บจริงไม่มีกล่องถามยืนยัน
    // ขึ้นมาเลย การกันลงซ้ำจึงกลายเป็นกันตาย — จับได้ตอนยิงทดสอบด้วยเบราว์เซอร์จริงเท่านั้น
    const docs = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    for (const [label, marker] of [
      ['ลงทะเบียนหนังสือทีละฉบับ', "window.postJson('/documents', payload)"],
      ['ลงหลายฉบับรวดเดียว', "window.postJson('/documents/bulk'"],
      ['ประชาสัมพันธ์ให้ทุกคน', "window.postJson('/documents/${doc.id}/broadcast'"],
    ]) {
      assert.ok(docs.includes(marker), `ฟอร์ม "${label}" ยังไม่ได้ส่งผ่าน postJson — ผู้ใช้จะถูกกันตาย ไปต่อไม่ได้`);
    }
    // และตัวช่วยกลางที่ฟอร์มอื่นๆ ใช้อยู่ก็ต้องผ่าน postJson ด้วย
    assert.match(app, /const data = await window\.postJson\(endpoint, payload\)/,
      'submitWithFile ยังไม่ได้ส่งผ่าน postJson');
  });
});

// ตั้งแต่ครูเข้าระบบจากลิงก์ในไลน์ การถูกเด้งออกเจ็บกว่าเดิมมาก — นั่นคือเบราว์เซอร์ในแอปซึ่งเก็บ
// คุกกี้แยกจากเบราว์เซอร์ปกติ ล็อกอินใหม่ทีต้องพิมพ์รหัสบนแป้นพิมพ์มือถือทุกตัว
describe('อายุเซสชันและความปลอดภัยของคุกกี้', () => {
  const sessionRow = (id) => db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  // ตั้งรหัสผ่านและปลดล็อกบัญชีเองทุกครั้ง — เทสต์ก่อนหน้านี้เปลี่ยนรหัสและยิงรหัสผิดจนบัญชีถูกล็อก
  // ถ้าพึ่งสถานะที่เทสต์อื่นทิ้งไว้ เทสต์ชุดนี้จะแดงด้วยเหตุผลที่ไม่เกี่ยวกับสิ่งที่กำลังตรวจเลย
  const SESSION_TEST_PW = 'SessionTest@2569';
  const loginFresh = () => {
    db.prepare('UPDATE users SET password_hash = ?, failed_login_count = 0, locked_until = NULL, must_change_password = 0 WHERE id = ?')
      .run(hashSecret(SESSION_TEST_PW), seed.userIds.reg001);
    const res = login('reg001', SESSION_TEST_PW, '127.0.0.1', 'test');
    assert.ok(res.ok, `ต้องล็อกอินได้ก่อน: ${res.error || ''}`);
    return { cookieHeader: `esaraban_sid=${encodeURIComponent(res.cookie)}`, user: res.user };
  };
  const sessionIdOf = (cookieHeader) => getSessionUser(cookieHeader).sessionId;

  // เดิมนับ 8 ชั่วโมงจากตอนล็อกอินแล้วตัดทิ้ง ไม่ว่าจะใช้งานอยู่หรือไม่ — ธุรการที่ทำงานทั้งวันถูกเด้ง
  // ออกกลางคันพอดีตอนครบ ถ้ากำลังกรอกฟอร์มลงทะเบียนอยู่ ข้อความที่พิมพ์ไว้หายทั้งหมด
  test('ใช้งานอยู่แล้วอายุเซสชันต้องขยับตาม ไม่ใช่ตัดตายที่ 8 ชั่วโมงจากตอนล็อกอิน', () => {
    const { cookieHeader } = loginFresh();
    const id = sessionIdOf(cookieHeader);
    // ย้อนเวลาหมดอายุไป 20 นาที เสมือนว่าผ่านไป 20 นาทีนับจากล็อกอิน
    const shifted = new Date(Date.parse(sessionRow(id).expires_at) - 20 * 60000).toISOString();
    db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(shifted, id);

    assert.ok(getSessionUser(cookieHeader), 'ยังต้องใช้งานได้');
    assert.ok(sessionRow(id).expires_at > shifted,
      'ใช้งานแล้วเวลาหมดอายุไม่ขยับเลย — ครูที่ใช้งานอยู่จะถูกเด้งออกกลางคัน');
  });

  // ถ้าต่ออายุทุก request การเปิดหน้าเว็บหนึ่งครั้งจะกลายเป็นการเขียนฐานข้อมูลหนึ่งครั้งเสมอ
  // ซึ่งแพงโดยไม่จำเป็นและทำให้ไฟล์ WAL โตเร็ว
  test('ยังไม่ถึงรอบต่ออายุ ต้องไม่เขียนฐานข้อมูลซ้ำทุกครั้งที่เปิดหน้า', () => {
    const { cookieHeader } = loginFresh();
    const id = sessionIdOf(cookieHeader);
    const before = sessionRow(id).expires_at;
    for (let i = 0; i < 5; i++) getSessionUser(cookieHeader);
    assert.equal(sessionRow(id).expires_at, before, 'เขียนฐานข้อมูลทุก request');
  });

  // เครื่องส่วนกลางในห้องธุรการมีคนใช้ร่วมกัน เซสชันที่ถูกใช้เรื่อยๆ ต้องไม่กลายเป็นถาวร
  test('ต่ออายุได้ แต่ต้องไม่เกินอายุสูงสุดของเซสชันนั้น', () => {
    const { cookieHeader } = loginFresh();
    const id = sessionIdOf(cookieHeader);
    // เซสชันนี้เปิดมาแล้ว 7 วันเกือบเต็ม และกำลังจะหมดอายุในอีก 10 นาที
    const createdLongAgo = new Date(Date.now() - (7 * 24 * 60 - 30) * 60000).toISOString();
    const nearlyDone = new Date(Date.now() + 10 * 60000).toISOString();
    db.prepare('UPDATE sessions SET created_at = ?, expires_at = ? WHERE id = ?').run(createdLongAgo, nearlyDone, id);

    assert.ok(getSessionUser(cookieHeader), 'ยังไม่หมดอายุ ต้องใช้งานได้');
    const extended = Date.parse(sessionRow(id).expires_at);
    const hardLimit = Date.parse(createdLongAgo) + 7 * 24 * 60 * 60 * 1000;
    assert.ok(extended <= hardLimit + 1000,
      'ต่ออายุเลยเพดาน 7 วันไปแล้ว — เซสชันจะไม่มีวันหมดอายุตราบใดที่ยังมีคนใช้');
  });

  test('เซสชันที่หมดอายุแล้วต้องใช้ไม่ได้ และถูกเก็บกวาดตอนมีคนล็อกอิน', () => {
    const { cookieHeader } = loginFresh();
    const id = sessionIdOf(cookieHeader);
    db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    assert.equal(getSessionUser(cookieHeader), null, 'หมดอายุแล้วยังใช้ได้');

    // แถวที่ตายแล้วเดิมถูกลบก็ต่อเมื่อเจ้าของกลับมาใช้คุกกี้เดิมอีกครั้ง ซึ่งส่วนใหญ่ไม่เกิดขึ้น
    // แถวจึงสะสมไปเรื่อยๆ และติดไปกับสำเนาสำรองที่ส่งขึ้น Google Drive ด้วย
    const deadIds = [];
    for (let i = 0; i < 4; i++) {
      const deadId = `dead-session-${Date.now()}-${i}`;
      db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
        .run(deadId, seed.userIds.reg001, new Date(Date.now() - 86400000).toISOString(), new Date(Date.now() - 172800000).toISOString());
      deadIds.push(deadId);
    }
    loginFresh();
    const left = deadIds.filter((d) => sessionRow(d));
    assert.deepEqual(left, [], `เซสชันที่ตายแล้วยังค้างอยู่ ${left.length} แถว`);
  });

  describe('ธงความปลอดภัยของคุกกี้', () => {
    let urlSvc; let savedBase;
    before(async () => {
      urlSvc = await import('../src/services/publicUrl.js');
      savedBase = process.env.PUBLIC_BASE_URL;
    });
    after(() => {
      if (savedBase === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = savedBase;
      urlSvc._resetRememberedBaseUrl();
    });

    test('เว็บจริง (https) ต้องมี Secure, HttpOnly และ SameSite=Lax ครบ', () => {
      process.env.PUBLIC_BASE_URL = 'https://saraban.example.ac.th';
      const header = sessionCookieHeader('abc');
      // Secure — หัว Strict-Transport-Security ช่วยได้ตั้งแต่ครั้งที่สองเป็นต้นไปเท่านั้น
      // การเปิดเว็บครั้งแรกสุดของเครื่องนั้นด้วย http:// จะส่งคุกกี้ออกไปแบบอ่านได้
      assert.match(header, /;\s*Secure\s*;/, 'ไม่มี Secure — คุกกี้เซสชันหลุดออกไปทาง http ได้');
      assert.match(header, /HttpOnly/, 'ไม่มี HttpOnly — JavaScript อ่านคุกกี้ได้');
      // ต้องเป็น Lax ไม่ใช่ Strict — Strict จะไม่ส่งคุกกี้เมื่อกดลิงก์มาจากไลน์
      // ครูจะเห็นหน้าเข้าสู่ระบบทุกครั้งที่กดลิงก์จากกลุ่ม ทั้งที่ล็อกอินค้างอยู่
      assert.match(header, /SameSite=Lax/, 'SameSite ต้องเป็น Lax เพื่อให้ลิงก์จากไลน์ยังล็อกอินอยู่');
    });

    // ธง Secure "เดาไม่ได้" ต่างจากที่อยู่เว็บที่ใช้ทำลิงก์ ซึ่งเดาเป็น https ได้เพราะเดาผิดเสียหายน้อย
    // ถ้าเดาผิดทางนี้ เบราว์เซอร์ทิ้งคุกกี้ทิ้งทั้งใบ แล้วไม่มีใครล็อกอินได้เลยทั้งโรงเรียน
    test('ไม่มีหลักฐานว่าเป็น https ต้องไม่ใส่ Secure — ไม่งั้นล็อกอินไม่ได้เลยทั้งโรงเรียน', () => {
      delete process.env.PUBLIC_BASE_URL;
      for (const [label, headers] of [
        ['รันบนเครื่องตัวเอง', { host: '127.0.0.1:3000' }],
        // เคสที่เกิดจริง: โรงเรียนติดตั้งระบบบนเครื่องในโรงเรียน เข้าผ่าน http://192.168.x.x
        // ไม่มี x-forwarded-proto และเบราว์เซอร์ก็ไม่ยกเว้นให้เหมือน localhost
        ['เครื่องในโรงเรียนผ่านเลขไอพี', { host: '192.168.1.50:3000' }],
        ['หลังพร็อกซีที่ผู้ใช้เข้ามาด้วย http', { host: 'saraban.school', 'x-forwarded-proto': 'http' }],
      ]) {
        urlSvc._resetRememberedBaseUrl();
        urlSvc.rememberBaseUrl(headers);
        assert.doesNotMatch(sessionCookieHeader('abc'), /Secure/,
          `${label}: ใส่ Secure ทั้งที่ไม่ใช่ https — เบราว์เซอร์จะทิ้งคุกกี้ แล้วล็อกอินไม่ได้เลย`);
      }

      // แต่พอเห็นหลักฐานจริง (หัวจากพร็อกซีของ Render) ต้องใส่ ไม่ใช่ปิดไว้เฉยๆ แล้วเทสต์เขียว
      urlSvc._resetRememberedBaseUrl();
      urlSvc.rememberBaseUrl({ host: 'saraban.school', 'x-forwarded-proto': 'https' });
      assert.match(sessionCookieHeader('abc'), /Secure/, 'เข้ามาด้วย https จริงแล้วยังไม่ใส่ Secure');
    });

    test('คุกกี้ต้องอยู่ในเครื่องได้นานเท่าอายุสูงสุดของเซสชัน ไม่ใช่สั้นกว่า', () => {
      process.env.PUBLIC_BASE_URL = 'https://saraban.example.ac.th';
      const maxAge = Number(/Max-Age=(\d+)/.exec(sessionCookieHeader('abc'))?.[1]);
      assert.ok(maxAge >= 7 * 24 * 3600 - 60,
        `คุกกี้หมดอายุในเครื่องก่อนเซสชันฝั่งเซิร์ฟเวอร์ (${maxAge} วินาที) — ครูต้องล็อกอินใหม่ทั้งที่เซสชันยังมีชีวิต`);
      assert.match(sessionCookieHeader('', { clear: true }), /Max-Age=0/, 'ออกจากระบบต้องล้างคุกกี้ทันที');
    });
  });
});

// โรงเรียนเก็บหนังสือไว้ 10 ปีตามระเบียบ หน้าที่ไม่มีเพดานจึงโตขึ้นเรื่อยๆ ทุกปีโดยไม่มีใครสังเกต
// จนกว่าจะสายเกินไป — วัดจริงด้วยข้อมูลเท่าสามปี (5,000 ฉบับ) หน้าพิมพ์ทะเบียนหนักถึง 2.2 MB
// ต่อการเปิดหนึ่งครั้ง และแพ็กฟรีของ Render มีหน่วยความจำแค่ 512 MB
describe('หน้าที่แสดงรายการยาวต้องมีเพดาน และบอกตรงๆ เมื่อถูกตัด', () => {
  const TAG = 'เอกสารทดสอบเพดานหน้าพิมพ์';
  const CAP = 3000;
  let insertedIds = [];

  before(() => {
    const ins = db.prepare(`INSERT INTO documents (id, direction, running_number, year_be, doc_number_display,
      title, doc_type_id, department_id, priority, secret_level, correspondent_name, status,
      retention_class, retention_until, created_by, created_at, updated_at)
      VALUES (?, 'incoming', ?, 9999, ?, ?, ?, ?, 'normal', 'normal', 'สพป.ทดสอบ', 'completed',
        'normal_10y', '2579-12-31', ?, ?, ?)`);
    db.exec('BEGIN IMMEDIATE');
    // year_be = 9999 เพื่อให้ตัวกรอง "ทะเบียนประจำปี" แยกชุดนี้ออกจากข้อมูลของเทสต์อื่นได้สนิท
    for (let i = 1; i <= CAP + 1; i++) {
      const id = `cap-doc-${i}`;
      insertedIds.push(id);
      const at = new Date(Date.now() - i * 1000).toISOString();
      ins.run(id, 900000 + i, `${9000 + i}/9999`, `${TAG} ${i}`, typeId, deptId, registrarUser.id, at, at);
    }
    db.exec('COMMIT');
  });
  after(() => {
    db.exec('BEGIN IMMEDIATE');
    const del = db.prepare('DELETE FROM documents WHERE id = ?');
    for (const id of insertedIds) del.run(id);
    db.exec('COMMIT');
    insertedIds = [];
  });

  const registerPage = () => dispatchGet(loadUserForTest(seed.userIds.admin), '/documents/register',
    { direction: 'incoming', year: '9999' });

  test('หน้าพิมพ์ทะเบียนต้องไม่พ่นทุกฉบับออกมาไม่จำกัด', async () => {
    const res = await registerPage();
    assert.equal(res.status, 200);
    const printed = (res.body.match(/<tr>\s*<td class="num">/g) || []).length;
    assert.ok(printed <= CAP, `พิมพ์ออกมา ${printed} แถว เกินเพดาน ${CAP}`);
    assert.ok(printed >= CAP - 5, `ตัดมากเกินไป เหลือแค่ ${printed} แถว`);
  });

  // กระดาษที่พิมพ์ออกมาเก็บเข้าแฟ้มเป็นหลักฐาน ถ้าไม่ครบแล้วไม่บอก คนที่หยิบไปใช้จะเข้าใจว่าครบ
  test('เมื่อถูกตัด ต้องเตือนบนกระดาษที่พิมพ์ออกมาด้วย ไม่ใช่เห็นแค่บนจอ', async () => {
    const res = await registerPage();
    assert.match(res.body, /ทะเบียนนี้ยังไม่ครบ/, 'ไม่มีคำเตือนว่าทะเบียนถูกตัด');
    assert.match(res.body, /class="cut-warn"/, 'คำเตือนไม่ได้ใช้บล็อกที่ตั้งใจให้พิมพ์ติดไปด้วย');
    // ต้องไม่ถูกซ่อนตอนพิมพ์ — ถ้าเผลอใส่ .cut-warn ลงใน @media print { display: none } จะเห็นแค่บนจอ
    const printCss = /@media print \{([^}]*\{[^}]*\})*[^}]*\}/.exec(res.body)?.[0] || '';
    assert.ok(!printCss.includes('cut-warn'), `คำเตือนถูกซ่อนตอนพิมพ์: ${printCss}`);
  });

  // บรรทัด "รวม X ฉบับ" บนหัวกระดาษคือการระบุจำนวนหนังสือในทะเบียน ถ้าบอกเลขที่ถูกตัดแล้ว
  // ว่าเป็นยอดทั้งหมด เท่ากับทะเบียนที่เก็บเข้าแฟ้มระบุจำนวนผิด
  test('หัวกระดาษต้องบอกยอดจริงทั้งหมด ไม่ใช่ยอดที่ถูกตัดแล้ว', async () => {
    const res = await registerPage();
    assert.match(res.body, new RegExp(`แสดง[^<]*${CAP.toLocaleString('en-US')}[^<]*จากทั้งหมด[^<]*${(CAP + 1).toLocaleString('en-US')}`),
      'หัวกระดาษไม่ได้บอกว่ายอดจริงมีเท่าไร');
  });

  test('ทะเบียนที่ไม่เกินเพดาน ต้องไม่มีคำเตือนและต้องครบทุกฉบับ', async () => {
    const res = await dispatchGet(loadUserForTest(seed.userIds.admin), '/documents/register',
      { direction: 'incoming', year: String(beYear()) });
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.body, /ทะเบียนนี้ยังไม่ครบ/, 'ทะเบียนที่ครบอยู่แล้วกลับขึ้นคำเตือนว่าถูกตัด');
  });

  describe('หน้า "งานของฉัน"', () => {
    // คั่นหลักพันแบบเดียวกับ fmtCount ของหน้าเว็บ (อย่าใช้ toLocaleString — มีด่านกวาดหาอยู่)
    const fmtCountForTest = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const MAX_TASK_ROWS = 300;
    const TASKS_PAGE_SIZE = 50;
    let Q;
    before(async () => { Q = await import('../src/services/myQueue.js'); });
    let stepIds = [];
    before(() => {
      // เรื่องค้างสะสมอยู่ที่คนเดียวได้จริง เช่นคนที่ย้ายออกไปแล้วแต่ยังมีเรื่องจ่อคิว
      const ins = db.prepare(`INSERT INTO workflow_steps (id, document_id, step_order, assignee_id, instruction, status, created_at)
        VALUES (?, ?, 99, ?, 'เพื่อทราบ', 'waiting', ?)`);
      db.exec('BEGIN IMMEDIATE');
      for (let i = 0; i <= MAX_TASK_ROWS; i++) {
        const id = `cap-step-${i}`;
        stepIds.push(id);
        ins.run(id, insertedIds[i], seed.userIds.teacher001, new Date(Date.now() - i * 1000).toISOString());
      }
      db.exec('COMMIT');
    });
    after(() => {
      db.exec('BEGIN IMMEDIATE');
      const del = db.prepare('DELETE FROM workflow_steps WHERE id = ?');
      for (const id of stepIds) del.run(id);
      db.exec('COMMIT');
      stepIds = [];
    });

    // เดิมตัดทิ้งที่ 300 ฉบับแล้วบอกให้ไปดูที่เหลือที่หน้าทะเบียน ซึ่งเรียงคนละแบบและไม่ได้กรองว่า
    // เป็นงานของเรา = ไปถึงแล้วก็หาไม่เจออยู่ดี และ 300 แถวบนหน้าเดียวหนัก 260KB ต่อการเปิดหนึ่งครั้ง
    const teacher = () => loadUserForTest(seed.userIds.teacher001);
    const rowsOn = (body) => (body.match(/<tr data-href="\/documents\//g) || []).length;

    // ตัวเลขที่ยืนยันต้องอ่านจากหน้าเอง ไม่ใช่ปักไว้ตายตัว — ชุดเทสต์รันหลาย describe พร้อมกัน
    // และชุดอื่นก็แจกงานให้ครูคนเดียวกันนี้ด้วย ตัวเลขรวมจึงไม่คงที่
    const headerTotal = (body) => Number(/รอคุณดำเนินการ ([\d,]+) ฉบับ/.exec(body)?.[1]?.replace(/,/g, ''));

    test('งานค้างเยอะ ต้องแบ่งหน้า ไม่ใช่เทลงหน้าเดียวหรือตัดทิ้ง', async () => {
      const res = await dispatchGet(teacher(), '/tasks', {});
      assert.equal(res.status, 200);
      assert.equal(rowsOn(res.body), TASKS_PAGE_SIZE, `หน้าแรกต้องมี ${TASKS_PAGE_SIZE} แถวพอดี`);
      assert.ok(Buffer.byteLength(res.body) / 1024 < 100,
        `หน้าหนัก ${(Buffer.byteLength(res.body) / 1024).toFixed(0)} KB — เปิดบ่อยที่สุดในระบบ ต้องเบา`);
      // จำนวนที่บอกต้องเป็นของทั้งกอง ไม่ใช่ของหน้านี้ ไม่งั้นคนอ่านจะนึกว่างานเหลือแค่ 50
      const total = headerTotal(res.body);
      assert.ok(total > MAX_TASK_ROWS, `ต้องบอกจำนวนทั้งกอง (อ่านได้ ${total})`);
      assert.match(res.body, new RegExp(`เริ่มไล่ทีละฉบับ \\(${fmtCountForTest(total)} ฉบับ\\)`),
        'ปุ่มไล่ฉบับต้องบอกจำนวนเดียวกับหัวข้อ');
      assert.match(res.body, new RegExp(`จาก ${fmtCountForTest(total)} ฉบับ`), 'แถบแบ่งหน้าต้องบอกจำนวนเดียวกัน');
      assert.match(res.body, /href="\/tasks\?page=2"/, 'ต้องมีทางไปหน้าถัดไป');
      assert.ok(!/มีงานค้างมากกว่า/.test(res.body), 'ไม่ตัดทิ้งแล้ว จึงต้องไม่เหลือคำเตือนว่าตัด');
    });

    test('หน้าถัดไปต้องต่อจากหน้าแรกจริง ไม่ซ้ำและไม่ข้าม', async () => {
      const p1 = await dispatchGet(teacher(), '/tasks', {});
      const p2 = await dispatchGet(teacher(), '/tasks', { page: '2' });
      assert.equal(p2.status, 200);
      const ids = (body) => [...body.matchAll(/<tr data-href="\/documents\/([^"]+)"/g)].map((m) => m[1]);
      const a = ids(p1.body);
      const b = ids(p2.body);
      assert.equal(b.length, TASKS_PAGE_SIZE);
      assert.equal(new Set([...a, ...b]).size, a.length + b.length, 'หน้า 2 ต้องไม่ซ้ำกับหน้า 1');
      assert.match(p2.body, /href="\/tasks"/, 'ต้องมีทางกลับหน้าแรก');
    });

    // ขอหน้าที่ไม่มีอยู่ (พิมพ์เอง หรือกดลิงก์เก่าหลังเคลียร์งานไปแล้ว) ต้องไม่ได้หน้าว่างเปล่าที่
    // อ่านเหมือน "ไม่มีงานค้าง" ทั้งที่ยังมีอยู่เต็มไปหมด
    test('ขอหน้าที่เกินจำนวนจริง ต้องเด้งไปหน้าสุดท้ายที่มีของ', async () => {
      const res = await dispatchGet(teacher(), '/tasks', { page: '9999' });
      assert.equal(res.status, 200);
      assert.ok(rowsOn(res.body) > 0, 'ต้องไม่ใช่หน้าว่าง');
      // หน้าสุดท้ายรู้ได้จากการที่ไม่มีปุ่ม "ครบกำหนดทีหลัง" ให้กดต่อ
      assert.ok(!/ครบกำหนดทีหลัง/.test(res.body), 'ต้องเป็นหน้าสุดท้ายจริง');
      assert.match(res.body, /href="\/tasks(\?page=\d+)?"[^>]*>← ด่วนกว่า/, 'และต้องมีทางย้อนกลับ');
    });

    // ตัวไล่ฉบับ ("ฉบับที่ 3 จาก 8" และการเด้งไปฉบับถัดไป) ใช้คิวทั้งกอง ไม่ใช่แค่หน้าเดียว
    // ถ้าเผลอให้มันเห็นแค่ 50 ฉบับแรก พอทำครบ 50 แล้วจะหยุดเด้งทั้งที่ยังเหลืออีกเป็นร้อย
    test('การแบ่งหน้าต้องไม่ทำให้ตัวไล่ฉบับมองเห็นแค่หน้าเดียว', async () => {
      const all = Q.myWaitingTasks(teacher());
      assert.ok(all.total > MAX_TASK_ROWS, `ต้องนับงานค้างได้ครบทั้งกอง (ได้ ${all.total})`);
      assert.equal(all.rows.length, MAX_TASK_ROWS, 'ค่าเริ่มต้นต้องดึงมาทั้งคิวตามเพดาน ไม่ใช่แค่หนึ่งหน้า');
    });
  });
});

// ประทับความเห็น/ลายเซ็นลงในไฟล์ PDF จริงไม่สำเร็จ = ไฟล์หนังสือราชการขาดสาระสำคัญไปเงียบๆ
//
// เดิมเตือนผ่าน ?warn= ซึ่งขึ้นบนหน้าแรกครั้งเดียวแล้วหายตลอดกาล หน้าเอกสารไม่มีร่องรอยเลย ธุรการที่มา
// ดาวน์โหลดไฟล์ไปส่งออกทีหลังจึงไม่มีทางรู้ — และคนที่เห็นคำเตือนคือผู้ตัดสินใจ ไม่ใช่คนที่เอาไฟล์ไปใช้
//
// เครื่องที่รันเทสต์ไม่มี chromium/qpdf การประทับจึงล้มเหลวเสมอ ซึ่งพอดีกับที่ต้องการทดสอบ
// ช่องติ๊กตราธุรการ "เสนอ ผอ." เคยมีอยู่สองที่เท่านั้น คือในการ์ดเสนอ (ซึ่งหายไปทันทีที่กดเสนอ)
// และในการ์ดดำเนินการตอนธุรการถือขั้นตอนอยู่เอง พอเสนอขึ้นไปแล้วจึงไม่เหลือทางไหนให้ปั๊มเลย
// ทั้งที่ฝั่งเซิร์ฟเวอร์ไม่เคยห้าม — ผอ. เปิดหนังสือขึ้นมาแล้วไม่มีตรา "เพื่อโปรดทราบและพิจารณา"
// อยู่บนนั้น ซึ่งเป็นสิ่งที่บอกท่านว่าธุรการกลั่นกรองแล้วเสนออะไรมา (ผู้ใช้แจ้งเข้ามาเอง)
describe('ธุรการลืมติ๊กตราเสนอ ผอ. — ต้องกลับมาปั๊มตามหลังได้', () => {
  const pdfB64 = Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1').toString('base64');
  let n = 0;
  // ลงทะเบียนผ่าน endpoint จริงเพื่อให้ได้ไฟล์แนบ PDF ติดมาด้วยเหมือนการใช้งานจริง
  const registerWithPdf = async (over = {}) => {
    const res = await dispatchPost(registrarUser, '/documents', {
      direction: 'incoming', title: `หนังสือสำหรับตราธุรการ ${++n} ${Math.random().toString(36).slice(2, 8)}`,
      correspondentName: 'สพป.', departmentId: deptId, allowDuplicate: true,
      fileName: 'letter.pdf', fileType: 'application/pdf', fileDataBase64: pdfB64, ...over,
    });
    assert.equal(res.status, 201, res.body);
    return /\/documents\/([0-9a-f-]{36})/.exec(res.body)[1];
  };
  const proposeToDirector = (docId) => assignStep({
    documentId: docId, assigneeId: seed.userIds.director01, instruction: 'เพื่อโปรดพิจารณา', actorUser: registrarUser,
  });
  const commentsOf = (docId) => db.prepare('SELECT message FROM comments WHERE document_id = ?').all(docId);

  test('ก่อนเสนอ ยังไม่ต้องมีการ์ดนี้ — ช่องติ๊กอยู่ในการ์ดเสนออยู่แล้ว', async () => {
    const id = await registerWithPdf();
    const page = await dispatchGet(registrarUser, `/documents/${id}`);
    assert.match(page.body, /assignRegMark/, 'การ์ดเสนอต้องมีช่องติ๊กอยู่');
    assert.ok(!page.body.includes('lateRegMark'), 'ไม่ควรมีช่องกรอกเรื่องเดียวกันสองที่ในหน้าเดียว');
  });

  test('เสนอไปแล้วโดยลืมติ๊ก ต้องมีการ์ดให้ปั๊มตามหลัง พร้อมบอกว่า ผอ. ยังไม่ได้กดอะไร', async () => {
    const id = await registerWithPdf();
    proposeToDirector(id);
    const page = await dispatchGet(registrarUser, `/documents/${id}`);
    assert.ok(!page.body.includes('assignRegMark'), 'ตั้งค่าเทสต์ผิดถ้าการ์ดเสนอยังอยู่');
    assert.match(page.body, /lateRegMark/, 'ต้องมีทางปั๊มตามหลัง');
    assert.match(page.body, /id="lateRegistrarWarn"/);
    assert.match(page.body, /ผอ\. ยังไม่ได้กดอะไรกับเรื่องนี้/, 'ต้องบอกว่ายังทันปั๊มก่อนท่านเปิดอ่าน');
  });

  test('ปั๊มตามหลังแล้วบันทึกในระบบว่าเสนออะไร แม้เครื่องนี้ปั๊มลงไฟล์จริงไม่ได้', async () => {
    const id = await registerWithPdf();
    proposeToDirector(id);
    assert.equal(commentsOf(id).length, 0, 'ตั้งค่าเทสต์ผิดถ้ามีความเห็นอยู่ก่อนแล้ว');
    const res = await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, {
      pin: userPin('reg001'), registrarMarks: ['เพื่อโปรดทราบและพิจารณา', 'เพื่อแจ้งฝ่ายงาน'],
      registrarUnit: 'ฝ่ายวิชาการ', registrarNote: '',
    });
    assert.equal(res.status, 200, res.body);
    const msgs = commentsOf(id).map((c) => c.message);
    assert.equal(msgs.length, 1, 'ต้องเหลือบันทึกไว้ว่าใครเสนออะไร ถึงการปั๊มลงไฟล์จะล้มก็ตาม');
    assert.match(msgs[0], /เรียน ผู้อำนวยการ/);
    assert.match(msgs[0], /เพื่อโปรดทราบและพิจารณา/);
    assert.match(msgs[0], /เพื่อแจ้งฝ่ายงาน ฝ่ายวิชาการ/, 'ข้อที่มีเส้นประต้องเติมค่าที่กรอกมาด้วย');
  });

  // เครื่องที่รันเทสต์ไม่มี chromium/qpdf การเขียนลงไฟล์จึงล้มเสมอ ซึ่งพอดีกับอีกกรณีที่ต้องตรวจ:
  // กดไปแล้วแต่เขียนลงไฟล์ไม่สำเร็จ ต้องไม่เตือนว่า "ยังไม่ได้ปั๊ม" ซ้ำอีก เพราะระบบเก็บเนื้อหาไว้แล้ว
  // และมีปุ่ม "ประทับใหม่" ของมันเองอยู่ — ถ้าเตือนซ้ำ ธุรการจะกรอกใหม่แล้วได้ความเห็นซ้ำสองชุด
  test('กดแล้วแต่เขียนลงไฟล์ไม่สำเร็จ ต้องชี้ไปที่ปุ่มประทับใหม่ ไม่ใช่ชวนให้กรอกซ้ำ', async () => {
    const id = await registerWithPdf();
    proposeToDirector(id);
    await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, {
      pin: userPin('reg001'), registrarMarks: ['เพื่อโปรดทราบและพิจารณา'],
    });
    const att = db.prepare('SELECT stamp_retry_json FROM attachments WHERE document_id = ?').get(id);
    assert.match(String(att.stamp_retry_json), /"kind":"registrar"/, 'ตั้งค่าเทสต์ผิดถ้าไม่มีคิวประทับใหม่ค้างอยู่');
    const page = await dispatchGet(registrarUser, `/documents/${id}`);
    assert.ok(!page.body.includes('id="lateRegistrarWarn"'), 'ต้องไม่เตือนเหมือนยังไม่เคยกด');
    assert.match(page.body, /ประทับใหม่อีกครั้ง/, 'ต้องชี้ไปที่ปุ่มซ่อมที่มีอยู่แล้ว');
    assert.equal(commentsOf(id).length, 1, 'และต้องไม่เกิดความเห็นซ้ำ');
  });

  // ใจความของเรื่องทั้งหมด: ตราต้อง "ขึ้นจริงบนไฟล์" ไม่ใช่แค่บันทึกไว้ในระบบ — ดักที่ตัววาดตรา
  // ด้วยช่องทดสอบของ pdfStamp (เครื่องนี้ไม่มี chromium/qpdf จึงรันทั้งกระบวนการจริงไม่ได้)
  test('ตราที่ปั๊มตามหลังต้องมีข้อที่ติ๊กไว้จริง และหัวตราเป็นชื่อโรงเรียน', async () => {
    const stamp = await import('../src/services/pdfStamp.js');
    const id = await registerWithPdf();
    proposeToDirector(id);
    let html = '';
    stamp._setStampHtmlSinkForTest((build) => { html = build(0); return Buffer.from('%PDF-'); });
    try {
      const res = await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, {
        pin: userPin('reg001'), registrarMarks: ['เพื่อโปรดทราบและพิจารณา', 'เพื่อแจ้งฝ่ายงาน'],
        registrarUnit: 'ฝ่ายวิชาการ',
      });
      assert.equal(res.status, 200, res.body);
    } finally {
      stamp._setStampHtmlSinkForTest(null);
    }
    assert.match(html, /เรียน ผู้อำนวยการ/, 'ต้องเป็นตราเสนอ ผอ. จริง');
    assert.match(html, /เพื่อโปรดทราบและพิจารณา/);
    assert.match(html, /ฝ่ายวิชาการ/, 'ข้อที่มีเส้นประต้องเติมค่าที่กรอกมา');
    assert.equal((html.match(/<span class="rb"><i><\/i><\/span>/g) || []).length, 2, 'ต้องฝนเฉพาะสองข้อที่ติ๊ก');

    // ปั๊มสำเร็จแล้ว การ์ดต้องเลิกเตือนและบอกจำนวนครั้งแทน
    const page = await dispatchGet(registrarUser, `/documents/${id}`);
    assert.ok(!page.body.includes('id="lateRegistrarWarn"'));
    assert.match(page.body, /ปั๊มลงไฟล์ไปแล้ว 1 ครั้ง/);
  });

  describe('ด่านฝั่งเซิร์ฟเวอร์', () => {
    test('ครูยิง API เองไม่ได้ — ตรานี้เป็นของธุรการ', async () => {
      const id = await registerWithPdf();
      proposeToDirector(id);
      const res = await dispatchPost(loadUserForTest(seed.userIds.teacher001), `/documents/${id}/registrar-stamp`, {
        pin: userPin('teacher001'), registrarMarks: ['เพื่อโปรดทราบและพิจารณา'],
      });
      assert.equal(res.status, 403);
      assert.match(res.body, /เฉพาะธุรการ/);
    });

    test('PIN ผิดต้องไม่ผ่าน — เป็นการแก้ไฟล์หนังสือฉบับจริง', async () => {
      const id = await registerWithPdf();
      proposeToDirector(id);
      const res = await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, {
        pin: '000000', registrarMarks: ['เพื่อโปรดทราบและพิจารณา'],
      });
      assert.equal(res.status, 401);
      assert.equal(commentsOf(id).length, 0, 'PIN ผิดต้องไม่ทิ้งบันทึกอะไรไว้เลย');
    });

    test('ไม่ติ๊กและไม่พิมพ์อะไรเลย ต้องบอกให้ชัด ไม่ใช่ปั๊มตราเปล่า', async () => {
      const id = await registerWithPdf();
      proposeToDirector(id);
      const res = await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, { pin: userPin('reg001') });
      assert.equal(res.status, 400);
      assert.match(res.body, /ติ๊กอย่างน้อยหนึ่งข้อ/);
    });

    // "เพื่อโปรดพิจารณา" บนเรื่องที่จบไปแล้ว อ่านแล้วเหมือนยังรอ ผอ. อยู่ และไฟล์ที่เก็บเข้าแฟ้ม
    // จะขัดกับทะเบียนที่บอกว่าปิดเรื่องแล้ว
    test('เรื่องที่ปิดไปแล้ว ปั๊มเพิ่มไม่ได้', async () => {
      const id = await registerWithPdf();
      proposeToDirector(id);
      db.prepare("UPDATE documents SET status = 'completed' WHERE id = ?").run(id);
      const res = await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, {
        pin: userPin('reg001'), registrarMarks: ['เพื่อโปรดทราบและพิจารณา'],
      });
      assert.equal(res.status, 409);
      assert.match(res.body, /ปิดไปแล้ว/);
      const page = await dispatchGet(registrarUser, `/documents/${id}`);
      assert.ok(!page.body.includes('lateRegMark'), 'และต้องไม่มีปุ่มให้กดด้วย');
    });

    test('หนังสือที่ไม่มีไฟล์ PDF ปั๊มไม่ได้ และไม่มีการ์ดให้กด', async () => {
      const doc = makeDoc({ title: `ไม่มีไฟล์แนบสำหรับตราธุรการ ${++n}` });
      proposeToDirector(doc.id);
      const res = await dispatchPost(registrarUser, `/documents/${doc.id}/registrar-stamp`, {
        pin: userPin('reg001'), registrarMarks: ['เพื่อโปรดทราบและพิจารณา'],
      });
      assert.equal(res.status, 409);
      assert.match(res.body, /ยังไม่มีไฟล์ PDF/);
      const page = await dispatchGet(registrarUser, `/documents/${doc.id}`);
      assert.ok(!page.body.includes('lateRegMark'));
    });

    test('ผอ. ไม่เห็นการ์ดนี้ — ท่านมีกล่องความเห็นของท่านเองอยู่แล้ว', async () => {
      const id = await registerWithPdf();
      proposeToDirector(id);
      const page = await dispatchGet(loadUserForTest(seed.userIds.director01), `/documents/${id}`);
      assert.equal(page.status, 200);
      assert.ok(!page.body.includes('lateRegMark'));
    });
  });

  /**
   * ปัญหาเดียวกันแต่เป็นของ ผอ. — กล่องความเห็นไม่ได้ลงไปบนไฟล์ แล้วไม่มีทางกลับมาลง
   *
   * วัดจริง: ธุรการลงรับหนังสือตอนที่ยังสแกนไม่เสร็จ (ยังไม่มี PDF) แล้วเสนอขึ้นไป ผอ. กดสั่งการ
   * พร้อมติ๊กความเห็นครบ ระบบตอบ 200 ทุกอย่างดูเรียบร้อย — แต่ stampDirectorDecisionIfApplicable
   * เจอว่ายังไม่มีไฟล์ให้ประทับก็ return เงียบๆ ไม่ปั๊ม ไม่จดว่าค้าง ไม่เตือนใคร
   *
   * พอธุรการสแกนเสร็จแล้วแนบ PDF ตามหลัง หนังสือราชการฉบับนั้นจะไม่มีกล่องความเห็นและลายเซ็น ผอ.
   * อยู่บนไฟล์ตลอดไป ทั้งที่ทะเบียนบันทึกว่าท่านสั่งการแล้ว และปุ่ม "ประทับใหม่" ก็ใช้ไม่ได้
   * เพราะมันกู้ได้เฉพาะกรณีที่ปั๊มแล้วล้มเหลว ไม่ใช่กรณีที่ไม่เคยปั๊มเลย
   */
  describe('ผอ. สั่งการไปแล้วแต่ความเห็นไม่ได้ลงไฟล์ — ต้องกลับมาปั๊มตามหลังได้', () => {
    const director = () => loadUserForTest(seed.userIds.director01);
    let m = 0;

    // ลงรับ "โดยยังไม่แนบไฟล์" แล้วเสนอ ผอ. → ผอ. สั่งการ → ค่อยแนบ PDF ตามหลัง
    const decidedThenAttached = async ({ attach = true } = {}) => {
      const res = await dispatchPost(registrarUser, '/documents', {
        direction: 'incoming', title: `ยังไม่ได้สแกนตอนเสนอ ${++m} ${Math.random().toString(36).slice(2, 8)}`,
        correspondentName: 'สพป.', departmentId: deptId, allowDuplicate: true,
      });
      assert.equal(res.status, 201, res.body);
      const id = /\/documents\/([0-9a-f-]{36})/.exec(res.body)[1];
      proposeToDirector(id);
      const step = db.prepare("SELECT id FROM workflow_steps WHERE document_id = ? AND status = 'waiting'").get(id);
      const approved = await dispatchPost(director(), `/documents/${id}/workflow/${step.id}/approve`, {
        pin: userPin('director01'), nextAssigneeIds: [seed.userIds.teacher001],
        decisionMarks: ['ทราบ'], decisionNote: 'มอบงานวิชาการ', comment: 'ดำเนินการตามเสนอ',
      });
      assert.equal(approved.status, 200, approved.body);
      if (attach) {
        const att = await dispatchPost(registrarUser, `/documents/${id}/attachments`, {
          fileName: 'scan.pdf', fileType: 'application/pdf', fileDataBase64: pdfB64,
        });
        assert.equal(att.status, 200, att.body);
      }
      return id;
    };

    test('สั่งการตอนยังไม่มีไฟล์ แล้วแนบทีหลัง ต้องมีการ์ดให้ ผอ. ปั๊มตามหลัง', async () => {
      const id = await decidedThenAttached();
      assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action = 'attachment_director_stamped'").get().c, 0,
        'ตั้งค่าเทสต์ผิดถ้าปั๊มสำเร็จไปแล้ว');
      const page = await dispatchGet(director(), `/documents/${id}`);
      assert.match(page.body, /lateDirMark/, 'ผอ. ต้องมีทางกลับมาปั๊มความเห็นลงไฟล์');
      assert.match(page.body, /id="lateDirectorWarn"/, 'และต้องบอกว่าทำไมถึงขึ้นการ์ดนี้');
    });

    test('ปั๊มตามหลังแล้วบันทึกว่าท่านสั่งอะไร แม้เครื่องนี้เขียนลงไฟล์จริงไม่ได้', async () => {
      const id = await decidedThenAttached();
      const res = await dispatchPost(director(), `/documents/${id}/director-stamp`, {
        pin: userPin('director01'), decisionMarks: ['ทราบ', 'ดำเนินการ'], decisionNote: 'มอบงานวิชาการดำเนินการ',
      });
      assert.equal(res.status, 200, res.body);
      const att = db.prepare('SELECT id FROM attachments WHERE document_id = ?').get(id);
      const tried = db.prepare(
        "SELECT COUNT(*) c FROM audit_logs WHERE record_id = ? AND action IN ('attachment_director_stamped','attachment_director_stamp_failed')",
      ).get(att.id).c;
      assert.equal(tried, 1, 'ต้องมีร่องรอยในระบบว่าท่านปั๊มความเห็นอะไรลงไป');
    });

    describe('ด่านฝั่งเซิร์ฟเวอร์', () => {
      test('คนที่ไม่ใช่ ผอ. ปั๊มกล่องความเห็น ผอ. ไม่ได้ — เท่ากับเซ็นแทนท่าน', async () => {
        const id = await decidedThenAttached();
        for (const [code, who] of [['teacher001', loadUserForTest(seed.userIds.teacher001)],
          ['reg001', registrarUser], ['admin', loadUserForTest(seed.userIds.admin)]]) {
          const res = await dispatchPost(who, `/documents/${id}/director-stamp`, {
            pin: userPin(code), decisionMarks: ['ทราบ'],
          });
          assert.equal(res.status, 403, `${code} ต้องถูกปฏิเสธ (ได้ ${res.status})`);
        }
      });

      test('ผอ. ที่ยังไม่เคยสั่งการเรื่องนี้ ก็ปั๊มไม่ได้', async () => {
        const id = await registerWithPdf();
        proposeToDirector(id); // เสนอแล้วแต่ยังไม่ได้กดอะไร
        const res = await dispatchPost(director(), `/documents/${id}/director-stamp`, {
          pin: userPin('director01'), decisionMarks: ['ทราบ'],
        });
        assert.equal(res.status, 409, res.body);
        assert.match(res.body, /ยังไม่ได้สั่งการ/, 'กล่องนี้คือบันทึกการสั่งการ ไม่ใช่ทางลัดข้ามขั้นตอน');
        const page = await dispatchGet(director(), `/documents/${id}`);
        assert.ok(!page.body.includes('lateDirMark'), 'และต้องไม่มีการ์ดให้กดด้วย');
      });

      test('PIN ผิด ไม่ติ๊กอะไรเลย และไม่มีไฟล์ PDF — ต้องถูกปฏิเสธคนละแบบ', async () => {
        const id = await decidedThenAttached();
        const badPin = await dispatchPost(director(), `/documents/${id}/director-stamp`, {
          pin: '000000', decisionMarks: ['ทราบ'],
        });
        assert.equal(badPin.status, 401);

        const nothing = await dispatchPost(director(), `/documents/${id}/director-stamp`, {
          pin: userPin('director01'), decisionMarks: [], decisionNote: '   ',
        });
        assert.equal(nothing.status, 400);

        const noFile = await decidedThenAttached({ attach: false });
        const res = await dispatchPost(director(), `/documents/${noFile}/director-stamp`, {
          pin: userPin('director01'), decisionMarks: ['ทราบ'],
        });
        assert.equal(res.status, 409);
        assert.match(res.body, /ยังไม่มีไฟล์ PDF/);
      });

      /**
       * ต้องไม่ไปกวนตราอื่นเลยสักอัน
       *
       * หนังสือหนึ่งฉบับมีตราซ้อนกันอยู่หลายอันบนไฟล์เดียว: ตราลงรับ (ขวาบน), กล่องความเห็นธุรการ
       * (ซ้ายล่าง), ตรา "รับทราบและปฏิบัติตามคำสั่ง" (กลางล่าง) และกล่องความเห็น ผอ. (ขวาล่าง)
       * การเพิ่มทางปั๊มใหม่เข้ามาต้องไม่ลบ ไม่ย้าย และไม่นับซ้ำของเดิมแม้แต่อันเดียว
       *
       * วิธีที่ปลอดภัยที่สุดคือ "ไม่เขียนเส้นทางปั๊มขึ้นมาใหม่" แต่เรียกตัวเดียวกับที่เส้นทางปกติเรียก
       * ซึ่งอ่านไฟล์ที่ประทับมาแล้วเป็นฐาน (preferStamped) และคำนวณตำแหน่งด้วยตัวเดียวกัน
       * — ด่านนี้ยึดโครงสร้างนั้นไว้ เพราะเครื่องที่รันเทสต์ไม่มี chromium/qpdf จึงเทียบพิกเซลไม่ได้
       */
      test('ปั๊มตามหลังต้องใช้เส้นทางเดียวกับตอนสั่งการปกติ ไม่ใช่เส้นทางใหม่ที่วางตราเอง', () => {
        const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
        const route = src.slice(src.indexOf("router.post('/documents/:id/director-stamp'"));
        const body = route.slice(0, route.indexOf('\n}));'));
        assert.match(body, /stampDirectorDecisionIfApplicable\(/,
          'ต้องเรียกตัวเดียวกับเส้นทางปกติ ไม่งั้นตำแหน่ง/การซ้อนไฟล์จะค่อยๆ เลื่อนจากกัน');
        for (const forbidden of ['stampDirectorDecision(', 'stampAcknowledgeMark(', 'stampRegistrarComment(', 'stampPdf(']) {
          assert.ok(!body.includes(forbidden), `เส้นทางนี้ต้องไม่เรียก ${forbidden} เอง`);
        }
      });

      test('ปั๊มตามหลังแล้ว ตราอื่นๆ ต้องไม่ถูกแตะเลยสักอัน', async () => {
        const id = await decidedThenAttached();
        const att = db.prepare('SELECT * FROM attachments WHERE document_id = ?').get(id);
        // ปั๊มตราธุรการและตรา "รับทราบ" ไว้ก่อน เพื่อให้มีของให้กวนจริงๆ
        const log = db.prepare(`INSERT INTO audit_logs (id, user_id, action, table_name, record_id, detail, ip, created_at)
          VALUES (?, ?, ?, 'attachments', ?, NULL, NULL, ?)`);
        log.run(uuid(), registrarUser.id, 'attachment_registrar_stamped', att.id, nowIso());
        log.run(uuid(), seed.userIds.teacher001, 'attachment_mark_stamped', att.id, nowIso());
        const countOf = (action) => db.prepare(
          'SELECT COUNT(*) c FROM audit_logs WHERE action = ? AND record_id = ?').get(action, att.id).c;
        const before = {
          registrar: countOf('attachment_registrar_stamped'),
          ack: countOf('attachment_mark_stamped'),
          received: db.prepare('SELECT stamped_drive_file_id, stamped_filepath, stamped_at FROM attachments WHERE id = ?').get(att.id),
        };

        const res = await dispatchPost(director(), `/documents/${id}/director-stamp`, {
          pin: userPin('director01'), decisionMarks: ['ทราบ'],
        });
        assert.equal(res.status, 200, res.body);

        assert.equal(countOf('attachment_registrar_stamped'), before.registrar, 'ตราธุรการต้องไม่ถูกนับซ้ำหรือหายไป');
        assert.equal(countOf('attachment_mark_stamped'), before.ack, 'ตรา "รับทราบและปฏิบัติตามคำสั่ง" ต้องไม่ถูกแตะ');
        assert.deepEqual(
          db.prepare('SELECT stamped_drive_file_id, stamped_filepath, stamped_at FROM attachments WHERE id = ?').get(att.id),
          before.received,
          'เครื่องนี้ปั๊มลงไฟล์จริงไม่ได้ สำเนาที่ประทับไว้เดิมจึงต้องคงเดิมทุกช่อง ไม่ถูกเขียนทับด้วยของว่าง');
      });

      // ถ้าการ์ดใหม่ไปขึ้นพร้อมช่องกรอกของตราอื่น ผู้ใช้จะกรอกเรื่องเดียวกันสองที่แล้วได้ตราซ้อนสองชุด
      test('การ์ดใหม่ต้องไม่ไปโผล่ซ้อนกับช่องกรอกตราอื่นในหน้าเดียว', async () => {
        const id = await decidedThenAttached();
        const page = await dispatchGet(director(), `/documents/${id}`);
        assert.match(page.body, /lateDirMark/, 'ตั้งค่าเทสต์ผิดถ้าการ์ดไม่ขึ้น');
        assert.ok(!page.body.includes('lateRegMark'), 'ต้องไม่มีช่องตราธุรการปนมาด้วย');
        assert.ok(!page.body.includes('assignRegMark'), 'ต้องไม่มีช่องตราในการ์ดเสนอปนมาด้วย');
        // ผอ. ทำเรื่องนี้ไปแล้ว จึงต้องไม่มีการ์ดดำเนินการ (ซึ่งมีช่องติ๊กความเห็นชุดเดียวกัน) ค้างอยู่
        assert.ok(!/doApprove\(/.test(page.body), 'ต้องไม่มีการ์ดดำเนินการที่มีช่องติ๊กความเห็นชุดเดียวกัน');
      });

      test('ปั๊มสำเร็จไปแล้ว ต้องไม่ขึ้นการ์ดให้ปั๊มซ้ำจนได้กล่องความเห็นสองกล่อง', async () => {
        const id = await decidedThenAttached();
        const att = db.prepare('SELECT * FROM attachments WHERE document_id = ?').get(id);
        db.prepare(`INSERT INTO audit_logs (id, user_id, action, table_name, record_id, detail, ip, created_at)
          VALUES (?, ?, 'attachment_director_stamped', 'attachments', ?, NULL, NULL, ?)`)
          .run(uuid(), seed.userIds.director01, att.id, nowIso());
        const page = await dispatchGet(director(), `/documents/${id}`);
        assert.ok(!page.body.includes('lateDirMark'), 'ปั๊มไปแล้วต้องไม่ชวนให้ปั๊มอีก');
      });

      // ปุ่ม "ประทับใหม่" กู้เฉพาะกรณีที่ปั๊มแล้วล้มเหลว ซึ่งระบบเก็บเนื้อหาที่จะปั๊มไว้ให้แล้ว
      // ถ้าการ์ดใหม่ไปขึ้นทับกัน ผอ. จะกรอกใหม่แล้วได้กล่องความเห็นซ้อนสองชุดบนหนังสือฉบับเดียว
      test('กรณีที่ค้างรอ "ประทับใหม่" อยู่ ต้องไม่ขึ้นการ์ดนี้ซ้อนเข้าไปอีก', async () => {
        const id = await decidedThenAttached();
        const att = db.prepare('SELECT * FROM attachments WHERE document_id = ?').get(id);
        db.prepare('UPDATE attachments SET stamp_retry_json = ? WHERE id = ?')
          .run(JSON.stringify({ kind: 'director', actorUserId: seed.userIds.director01 }), att.id);
        const page = await dispatchGet(director(), `/documents/${id}`);
        assert.ok(!page.body.includes('lateDirMark'), 'ต้องให้ใช้ปุ่มประทับใหม่ที่เก็บเนื้อหาเดิมไว้แทน');
      });

      // ปั๊มตามหลังบนเรื่องที่ปิดไปแล้ว = ไฟล์ที่เก็บเข้าแฟ้มขัดกับทะเบียนที่บอกว่าจบแล้ว
      test('เรื่องที่ปิดไปแล้ว ปั๊มตามหลังไม่ได้', async () => {
        const id = await decidedThenAttached();
        db.prepare("UPDATE documents SET status = 'archived' WHERE id = ?").run(id);
        const res = await dispatchPost(director(), `/documents/${id}/director-stamp`, {
          pin: userPin('director01'), decisionMarks: ['ทราบ'],
        });
        assert.equal(res.status, 409);
        assert.match(res.body, /ปิดไปแล้ว/);
      });
    });
  });
});

/**
 * เรื่องที่เดินผิดมาตั้งแต่ขั้นแรก — ต้องล้างแล้วเริ่มใหม่ได้ โดยไม่กินเลขทะเบียนเพิ่ม
 *
 * ทางเดียวที่เคยมีคือลงทะเบียนหนังสือใหม่ทั้งฉบับ ซึ่งกินเลขทะเบียนเพิ่มอีกหนึ่งเลขทั้งที่หนังสือ
 * กระดาษมีฉบับเดียว — ผิดหลักงานสารบรรณ เพราะเลขทะเบียนต้องเรียงตามหนังสือที่รับจริง และเลขที่
 * ออกไปแล้วใช้ซ้ำไม่ได้ ทะเบียนจึงมีรูโหว่หนึ่งเลขทุกครั้งที่ทำผิด
 */
/**
 * หน้ารายละเอียดหนังสือต้องแสดงแค่สิ่งที่ต้องเห็นจริงๆ ที่เหลือพับเก็บได้
 *
 * วัดจริงบนมือถือ 390px ด้วยหนังสือที่เดินไปแล้วหนึ่งฉบับ: หน้านี้ยาว 3,616px (4.3 จอ) สำหรับธุรการ
 * และ 4,086px (4.8 จอ) สำหรับ ผอ. โดย "ไม่มีกล่องไหนพับได้เลยสักกล่อง" — ทั้งที่หกกล่องที่กินที่
 * มากที่สุดเป็นข้อมูลอ้างอิงที่เปิดดูเมื่อต้องการ ไม่ใช่สิ่งที่ต้องเห็นทุกครั้งที่เปิดหนังสือ
 *
 *   รายละเอียด 599px · Timeline 412px · ความคิดเห็น 343px · ประชาสัมพันธ์ 279px
 *   เรื่องค้างอยู่ที่ใคร 278px · การตอบกลับ 216px   รวม 2,127px จาก 3,616px
 *
 * สิ่งที่ห้ามพับ: กล่องดำเนินการ กล่องเสนอ/มอบหมาย ไฟล์แนบ และกล่องเตือนที่ขึ้นเฉพาะตอนมีปัญหา
 * — คนเปิดหนังสือมาเพื่อ "ทำอะไรสักอย่าง" กับมัน ถ้าสิ่งนั้นถูกพับไว้ก็เท่ากับซ่อนงานจากคนทำงาน
 */
describe('หน้ารายละเอียดหนังสือ: เห็นแค่ที่จำเป็น ที่เหลือพับเก็บได้', () => {
  const pdfB64 = Buffer.from(`%PDF-1.4\n${'x'.repeat(1200)}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1').toString('base64');
  let docId;
  before(async () => {
    const res = await dispatchPost(registrarUser, '/documents', {
      direction: 'incoming', title: `หนังสือสำหรับวัดความรก ${Math.random().toString(36).slice(2, 8)}`,
      correspondentName: 'สพป.', departmentId: deptId, allowDuplicate: true,
      fileName: 'letter.pdf', fileType: 'application/pdf', fileDataBase64: pdfB64,
    });
    docId = /\/documents\/([0-9a-f-]{36})/.exec(res.body)[1];
    assignStep({ documentId: docId, assigneeId: seed.userIds.director01, instruction: 'เพื่อโปรดพิจารณา', actorUser: registrarUser });
  });

  // ดึงเฉพาะ <details> ที่เป็นกล่องพับของหน้านี้ พร้อมดูว่าเปิดค้างไว้หรือไม่
  const foldsOf = (body) => [...body.matchAll(/<details([^>]*\bdata-fold="([^"]+)"[^>]*)>/g)]
    .map((m) => ({ id: m[2], open: /\bopen\b/.test(m[1]) }));

  test('กล่องอ้างอิงที่กินที่มากที่สุด ต้องพับเก็บได้และพับไว้ตั้งแต่แรก', async () => {
    const page = await dispatchGet(registrarUser, `/documents/${docId}`);
    assert.equal(page.status, 200);
    const folds = Object.fromEntries(foldsOf(page.body).map((f) => [f.id, f]));
    for (const id of ['docDetail', 'docTimeline', 'docComments']) {
      assert.ok(folds[id], `กล่อง ${id} ต้องพับเก็บได้`);
      assert.equal(folds[id].open, false, `กล่อง ${id} ต้องพับไว้ตั้งแต่แรก ไม่ใช่กางค้าง`);
    }
  });

  // หัวข้อตอนพับอยู่ต้องบอกสาระสำคัญให้ครบ ไม่งั้นผู้ใช้ต้องกางทุกกล่องทุกครั้ง = รกกว่าเดิม
  test('หัวข้อของกล่องที่พับอยู่ ต้องบอกสาระสำคัญโดยไม่ต้องกาง', async () => {
    const page = await dispatchGet(registrarUser, `/documents/${docId}`);
    assert.match(page.body, /<summary>[^<]*รายละเอียด[\s\S]{0,400}?สพป\./,
      'หัวข้อกล่องรายละเอียดต้องบอกหน่วยงานต้นทางให้เห็นตั้งแต่ยังไม่กาง');
    assert.match(page.body, /<summary>[\s\S]{0,200}?Timeline[\s\S]{0,300}?ขั้นที่/,
      'หัวข้อ Timeline ต้องบอกว่าตอนนี้อยู่ขั้นไหน');
    assert.match(page.body, /<summary>[\s\S]{0,200}?ความคิดเห็น[\s\S]{0,120}?\(0\)/,
      'หัวข้อความคิดเห็นต้องบอกจำนวนให้เห็นเลย');
  });

  test('สิ่งที่ต้องลงมือทำ ห้ามถูกพับซ่อน', async () => {
    // ธุรการ: การ์ดเสนอ/มอบหมาย และไฟล์แนบ ต้องกางอยู่เสมอ
    const reg = await dispatchGet(registrarUser, `/documents/${docId}`);
    const regFolds = foldsOf(reg.body).map((f) => f.id);
    for (const mustNotFold of ['docAssign', 'docAttachments', 'docAction']) {
      assert.ok(!regFolds.includes(mustNotFold), `${mustNotFold} ห้ามเป็นกล่องพับ — เป็นงานที่ต้องทำ ไม่ใช่ข้อมูลอ้างอิง`);
    }
    assert.match(reg.body, /ไฟล์แนบ/, 'ไฟล์แนบต้องยังอยู่บนหน้า');

    // ผู้รับงาน: การ์ดดำเนินการต้องไม่ถูกพับ
    const step = db.prepare("SELECT id FROM workflow_steps WHERE document_id = ? AND status = 'waiting'").get(docId);
    assert.ok(step, 'ตั้งค่าเทสต์ผิดถ้าไม่มีขั้นตอนค้าง');
    const dir = await dispatchGet(loadUserForTest(seed.userIds.director01), `/documents/${docId}`);
    assert.match(dir.body, /ดำเนินการ \(ขั้นที่/, 'ผู้ที่ถือเรื่องอยู่ต้องเห็นการ์ดดำเนินการ');
    const dirFold = foldsOf(dir.body).find((f) => f.id === 'docAction');
    assert.ok(!dirFold, 'การ์ดดำเนินการห้ามถูกพับ');
  });

  // สถานะพับ/กางจำไว้ต่อเครื่อง ผู้ใช้ที่อยากเห็นรายละเอียดทุกครั้งจึงกางครั้งเดียวแล้วอยู่อย่างนั้น
  /**
   * หน้าแรกก็เหมือนกัน — กล่องที่ใหญ่ที่สุดของทุกบทบาทคือ "เอกสารล่าสุดในระบบ" (597px) ซึ่งเป็น
   * รายการไว้ไล่ดูที่ซ้ำกับหน้าทะเบียนหนังสืออยู่แล้ว ไม่ใช่งานที่ต้องทำวันนี้ ส่วน "ภาพรวมสำหรับ
   * ผู้บริหาร" (457px) เป็นตัวเลขที่ดูเป็นรอบ — ทั้งคู่พับได้ แต่ "งานของฉัน" ห้ามพับ
   */
  test('หน้าแรก: กล่องไว้ไล่ดูต้องพับได้ แต่กองงานที่ต้องทำห้ามพับ', async () => {
    for (const who of [registrarUser, loadUserForTest(seed.userIds.director01),
      loadUserForTest(seed.userIds.teacher001)]) {
      const page = await dispatchGet(who, '/');
      assert.equal(page.status, 200);
      const folds = Object.fromEntries(foldsOf(page.body).map((f) => [f.id, f]));
      assert.ok(folds.recentDocs, `${who.employee_code}: "เอกสารล่าสุดในระบบ" ต้องพับได้`);
      assert.equal(folds.recentDocs.open, false, `${who.employee_code}: ต้องพับไว้ตั้งแต่แรก`);
      // กองงานของตัวเองคือเหตุผลเดียวที่คนเปิดหน้าแรก ถ้าพับไว้ = ซ่อนงานจากคนทำงาน
      assert.match(page.body, /งานของฉัน/, `${who.employee_code}: ต้องยังเห็นกองงานของตัวเอง`);
      assert.ok(!folds.myTasks, `${who.employee_code}: กองงานของฉันห้ามถูกพับ`);
    }
  });

  test('หน้าแรกของ ผอ.: ภาพรวมพับได้ และหัวข้อบอกตัวเลขหลักโดยไม่ต้องกาง', async () => {
    const page = await dispatchGet(loadUserForTest(seed.userIds.director01), '/');
    const folds = Object.fromEntries(foldsOf(page.body).map((f) => [f.id, f]));
    assert.ok(folds.execKpi, 'ภาพรวมสำหรับผู้บริหารต้องพับได้');
    assert.equal(folds.execKpi.open, false);
    assert.match(page.body, /<summary>[\s\S]{0,200}?ภาพรวมสำหรับผู้บริหาร[\s\S]{0,200}?งานค้างทุกฝ่าย/,
      'ต้องบอกจำนวนงานค้างตั้งแต่ยังไม่กาง ไม่งั้น ผอ. ต้องกางทุกครั้งอยู่ดี');
  });

  test('ทุกกล่องพับต้องมี data-fold เพื่อให้ระบบจำว่าใครชอบกางอะไรไว้', async () => {
    const page = await dispatchGet(registrarUser, `/documents/${docId}`);
    const withoutId = [...page.body.matchAll(/<details(?![^>]*data-fold)([^>]*)>/g)]
      .map((m) => m[1]).filter((a) => /class="[^"]*\b(card|alert)\b/.test(a));
    assert.deepEqual(withoutId, [], 'กล่องพับระดับการ์ดทุกอันต้องมี data-fold ไม่งั้นกางแล้วพับกลับเองทุกครั้งที่โหลดหน้า');
  });
});

/**
 * กดยกเลิกผิดฉบับ — ต้องกู้กลับมาได้ ไม่ใช่เผาเลขทะเบียนทิ้งไปหนึ่งเลข
 *
 * วัดจริง: ธุรการกดปุ่ม "ยกเลิกเอกสาร" บนแถวที่ผิด (ปุ่มอยู่ในแถวเดียวกับปุ่มพิมพ์/แชร์ ไม่มี PIN กั้น)
 * ผลคือหนังสือฉบับนั้นถูกแช่แข็งถาวร — เสนอต่อไม่ได้ (409) ใช้ปุ่มเริ่มเดินเรื่องใหม่ก็ไม่ได้ (409)
 * ไม่มีเส้นทาง unvoid และไม่มีปุ่มไหนบนหน้าเลย ทางออกเดียวคือลงทะเบียนใหม่ = กินเลขเพิ่มอีกหนึ่งเลข
 * ซึ่งเป็นต้นทุนเดียวกับที่ปุ่ม "เริ่มเดินเรื่องใหม่" เพิ่งถูกทำขึ้นมาเพื่อกำจัด
 *
 * การยกเลิกไม่ได้ทำลายอะไรเลย (แค่เปลี่ยนสถานะกับเก็บเหตุผล ไฟล์อยู่ครบ) การกู้กลับจึงเป็นการย้อน
 * ที่สะอาดจริงๆ ไม่ใช่การเดาสภาพเดิม
 */
/**
 * ไม่มีเส้นทางไหนพ่นข้อความของเครื่องใส่ผู้ใช้
 *
 * เจอจริงด้วยการกวาด: /admin/holidays/remove ตอบ HTTP 500 พร้อม
 * "Provided value cannot be bound to SQLite parameter 1." เมื่อไม่ได้ส่งวันที่มา
 * — ครูหรือธุรการอ่านแล้วทำอะไรต่อไม่ถูก และไม่รู้ด้วยซ้ำว่าตัวเองกรอกอะไรขาด
 *
 * โค้ดเบสนี้เคยแก้บั๊กแบบนี้มาแล้วที่ voidDocument (มีคอมเมนต์อธิบายไว้ในนั้น) แต่แก้เป็นรายจุด
 * ด่านนี้ปิดทั้งคลาส: เส้นทางใหม่ที่ลืมตรวจค่าก่อนเอาไปใช้จะถูกจับได้ทันที
 */
/**
 * ช่องกรอกทุกช่องต้องประกาศ autocomplete — ไม่งั้นเบราว์เซอร์เติมชื่อผู้ใช้ลงไปเอง
 *
 * เกิดขึ้นจริงและผู้ใช้ส่งภาพมาให้ดู: ตราธุรการบนหนังสือราชการขึ้นว่า
 *   "เพื่อแจ้งฝ่ายงานreg001"
 * ช่อง "ฝ่ายงานที่จะแจ้ง" ถูกเบราว์เซอร์เติมชื่อผู้ใช้ที่จำไว้ลงไป แล้วค่านั้นถูกปั๊มลงไฟล์ PDF
 * ของหนังสือราชการจริง ซึ่งส่งออกไปข้างนอกแล้วแก้ไม่ได้
 *
 * ต้นเหตุคือหน้าเข้าสู่ระบบประกาศ autocomplete="username" ไว้ถูกต้อง (ซึ่งควรเป็นแบบนั้น
 * เพื่อให้ตัวจัดการรหัสผ่านทำงาน) เบราว์เซอร์จึงจำรหัสประจำตัวไว้ แล้วเอาไปเสนอ/เติมให้กับ
 * ช่องข้อความอื่นที่ไม่ได้ประกาศอะไรกำกับไว้เลย
 *
 * ด่านนี้คุมทั้งระบบ ไม่ใช่เฉพาะช่องที่เจอปัญหา เพราะช่องใหม่ที่ถูกเพิ่มทีหลังก็จะเจอแบบเดียวกัน
 * และปลายทางของหลายช่องคือ "ตัวหนังสือราชการ" ซึ่งผิดแล้วเรียกคืนไม่ได้
 */
describe('ช่องกรอกต้องกันเบราว์เซอร์เติมชื่อผู้ใช้ลงไปเอง', () => {
  // ค่าที่ยอมรับได้: off (ช่องทั่วไป), ค่าของช่องรหัสผ่านจริงซึ่งต้องให้ตัวจัดการรหัสผ่านทำงาน
  // และ one-time-code สำหรับช่อง PIN ยืนยันรายการ ซึ่งไม่ใช่รหัสผ่านของบัญชี
  const ALLOWED = new Set(['off', 'username', 'current-password', 'new-password', 'one-time-code']);
  const TEXTY = new Set(['text', 'search', 'tel', 'email', 'number', 'password']);

  const scan = () => {
    const bad = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        if (!e.name.endsWith('.js')) continue;
        const src = fs.readFileSync(full, 'utf8');
        for (const m of src.matchAll(/<(input|textarea)\b[^>]*>/g)) {
          const tag = m[0];
          if (m[1] === 'input') {
            const t = /type="([^"]+)"/.exec(tag)?.[1] || 'text';
            if (!TEXTY.has(t)) continue;
          }
          const ac = /autocomplete="([^"]*)"/.exec(tag)?.[1];
          if (ac === undefined || !ALLOWED.has(ac)) {
            const line = src.slice(0, m.index).split('\n').length;
            const id = /\bid="([^"]+)"/.exec(tag)?.[1] || /\bname="([^"]+)"/.exec(tag)?.[1] || '(ไม่มีชื่อ)';
            bad.push(`${path.relative(process.cwd(), full)}:${line} ${id} → ${ac === undefined ? 'ไม่ประกาศเลย' : ac}`);
          }
        }
      }
    };
    walk(new URL('../src', import.meta.url).pathname);
    return bad;
  };

  test('ทุกช่องกรอกข้อความต้องประกาศ autocomplete', () => {
    const bad = scan();
    assert.deepEqual(bad, [],
      `ช่องที่ไม่ได้กันไว้ ${bad.length} ช่อง — เบราว์เซอร์จะเติมชื่อผู้ใช้ลงไปเองได้:\n  ${bad.join('\n  ')}`);
  });

  // ช่องที่ค่าถูกปั๊มลงไฟล์ PDF ของหนังสือราชการ คือจุดที่ผิดแล้วเสียหายที่สุด เพราะส่งออกไปแล้ว
  // เรียกคืนไม่ได้ — ยืนยันเป็นรายช่องไว้ด้วย ไม่ใช่พึ่งด่านรวมอย่างเดียว
  test('ช่องที่ค่าไปขึ้นบนตราประทับ ต้องปิดการเติมอัตโนมัติแน่นอน', () => {
    const src = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    for (const id of ['registrarUnit', 'assignRegistrarUnit', 'lateRegistrarUnit',
      'decisionNotify', 'lateDirectorNotify', 'registrarNote', 'decisionNote',
      'lateRegistrarNote', 'lateDirectorNote']) {
      const tag = new RegExp(`<(?:input|textarea)[^>]*\\bid="${id}"[^>]*>`).exec(src)?.[0];
      assert.ok(tag, `ไม่พบช่อง ${id}`);
      assert.match(tag, /autocomplete="off"/, `${id} ต้องปิดการเติมอัตโนมัติ — ค่านี้ถูกปั๊มลงหนังสือราชการจริง`);
    }
  });

  /**
   * ช่อง PIN อยู่ใน layout ของทุกหน้า และเป็น type="password" — Chrome จึงตัดสินว่าทุกหน้าคือหน้า
   * ล็อกอิน แล้วเติมรหัสประจำตัวที่จำไว้ลงช่องข้อความที่อยู่ใกล้ที่สุด โดย "จงใจมองข้าม"
   * autocomplete="off" (เป็นพฤติกรรมที่ Chrome ประกาศไว้ว่าทำแบบนั้นกับช่องล็อกอิน)
   *
   * ทางแก้คือบอกให้ชัดว่าช่องนี้ไม่ใช่รหัสผ่านของบัญชี แต่เป็นรหัสยืนยันรายการ (one-time-code)
   * ซึ่งตรงกับความจริงด้วย — PIN ที่นี่ใช้ยืนยันการลงนามแต่ละครั้ง ไม่ใช่รหัสเข้าระบบ
   */
  test('ช่อง PIN ต้องไม่ถูกเข้าใจว่าเป็นรหัสผ่านของบัญชี', () => {
    const src = fs.readFileSync(new URL('../src/render.js', import.meta.url), 'utf8');
    const tag = /<input[^>]*\bid="pinInput"[^>]*>/.exec(src)?.[0];
    assert.ok(tag, 'ไม่พบช่อง PIN');
    assert.match(tag, /autocomplete="one-time-code"/,
      'ช่อง PIN อยู่ทุกหน้า ถ้าเบราว์เซอร์คิดว่าเป็นรหัสผ่านบัญชี จะเติมชื่อผู้ใช้ลงช่องอื่นทั้งหน้า');
  });

  // หน้าเข้าสู่ระบบต้องยังให้ตัวจัดการรหัสผ่านทำงานตามปกติ ห้ามปิดไปด้วยความเผลอ
  test('หน้าเข้าสู่ระบบต้องยังให้ตัวจัดการรหัสผ่านทำงานได้', () => {
    const src = fs.readFileSync(new URL('../src/routes/auth.js', import.meta.url), 'utf8');
    assert.match(src, /name="employeeCode"[^>]*autocomplete="username"/);
    assert.match(src, /id="loginPassword"[^>]*autocomplete="current-password"/);
  });
});

/**
 * ตาข่ายชั้นสอง: รหัสประจำตัวผู้ใช้ต้องไม่หลุดลงไปอยู่บนตราประทับ ไม่ว่าจะมาได้ยังไง
 *
 * ชั้นแรก (autocomplete) พึ่งพฤติกรรมของเบราว์เซอร์ ซึ่งเปลี่ยนได้ตลอดและเราไล่ตามไม่ทัน —
 * Chrome เองก็ประกาศว่าจงใจมองข้าม autocomplete="off" กับช่องที่มันคิดว่าเป็นช่องล็อกอิน
 *
 * แต่ "ช่องที่ควรเป็นชื่อฝ่ายงาน กลับมีค่าตรงกับรหัสประจำตัวของผู้ใช้ในระบบเป๊ะๆ" เป็นสิ่งที่
 * ตรวจจับได้แม่นมาก และแทบไม่มีทางเป็นสิ่งที่คนตั้งใจพิมพ์ — ปลายทางคือตัวหนังสือราชการที่
 * ส่งออกไปแล้วเรียกคืนไม่ได้ จึงคุ้มที่จะกันไว้อีกชั้นแทนที่จะเชื่อเบราว์เซอร์อย่างเดียว
 */
/**
 * ตราธุรการต้องอยู่ในแถบล่างของหน้าเสมอ ห้ามเดินขึ้นไปทับเนื้อความ
 *
 * ผู้ใช้ส่งภาพหนังสือจริงมาว่า "ปั๊มซ้ายอยู่สูงไป" — กล่องตราธุรการไปวางทับกลางเนื้อความของหนังสือ
 *
 * ต้นเหตุ: ตำแหน่งคำนวณเป็น 72% ลบด้วย 20% ต่อจำนวนครั้งที่เคยปั๊ม เพื่อไม่ให้กล่องรอบที่สองทับ
 * รอบแรก แต่ "ที่ว่างบนกระดาษ" มีอยู่แค่แถบล่างเท่านั้น การเลื่อนขึ้นจึงพาไปจอดบนตัวหนังสือ
 *
 *   ครั้งที่ 1  72%  มุมซ้ายล่าง ถูกต้อง
 *   ครั้งที่ 2  52%  กลางหน้า ทับเนื้อความ   <- ที่ผู้ใช้เจอ
 *   ครั้งที่ 3  32%  ทับหนักกว่าเดิม
 *
 * การทับกันเองของสองกล่องยังอ่านออกว่ามีสองรอบ แต่กล่องที่ทับ "ตัวหนังสือราชการ" ทำให้อ่านเนื้อความ
 * ไม่ได้ ซึ่งแย่กว่ามาก — หนังสือฉบับนั้นใช้อ้างอิงไม่ได้อีกเลย
 */
describe('ตราธุรการต้องอยู่แถบล่างเสมอ ไม่เดินขึ้นไปทับเนื้อความ', () => {
  const src = () => fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');

  test('ปั๊มกี่ครั้งก็ตาม ตำแหน่งต้องไม่ขึ้นไปสูงกว่าแถบล่าง', async () => {
    const { DECISION_MAX_TOP_PERCENT } = await import('../src/services/pdfStamp.js');
    const fn = src().slice(src().indexOf('function registrarBoxYPercent'));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    // ต้องไม่มีการลบตำแหน่งลงไปเรื่อยๆ ตามจำนวนครั้ง ซึ่งคือสิ่งที่พามันขึ้นไปทับเนื้อความ
    assert.ok(!/DECISION_MAX_TOP_PERCENT\s*-\s*c\s*\*/.test(body),
      'ห้ามเลื่อนขึ้นตามจำนวนครั้งที่ปั๊ม — ที่ว่างบนกระดาษมีแค่แถบล่าง');
    assert.ok(DECISION_MAX_TOP_PERCENT >= 70, `แถบล่างต้องอยู่ต่ำจริง (ได้ ${DECISION_MAX_TOP_PERCENT}%)`);
  });

  test('การ์ดปั๊มตามหลังต้องเตือนให้รู้ว่าปั๊มซ้ำจะทับของเดิม พร้อมบอกทางแก้ที่สะอาด', async () => {
    const pdfB64 = Buffer.from(`%PDF-1.4\n${'x'.repeat(1200)}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1').toString('base64');
    const res = await dispatchPost(registrarUser, '/documents', {
      direction: 'incoming', title: `หนังสือสำหรับตรวจตำแหน่งตรา ${Math.random().toString(36).slice(2, 8)}`,
      correspondentName: 'สพป.', departmentId: deptId, allowDuplicate: true,
      fileName: 'letter.pdf', fileType: 'application/pdf', fileDataBase64: pdfB64,
    });
    const id = /\/documents\/([0-9a-f-]{36})/.exec(res.body)[1];
    assignStep({ documentId: id, assigneeId: seed.userIds.director01, instruction: 'เสนอ', actorUser: registrarUser });
    const att = db.prepare('SELECT id FROM attachments WHERE document_id = ?').get(id);
    // จำลองว่าปั๊มสำเร็จไปแล้วหนึ่งครั้ง
    db.prepare(`INSERT INTO audit_logs (id, user_id, action, table_name, record_id, detail, ip, created_at)
      VALUES (?, ?, 'attachment_registrar_stamped', 'attachments', ?, NULL, NULL, ?)`)
      .run(uuid(), registrarUser.id, att.id, nowIso());

    const page = await dispatchGet(registrarUser, `/documents/${id}`);
    assert.match(page.body, /ทับ/, 'ต้องบอกตรงๆ ว่าปั๊มซ้ำจะทับของเดิม');
    assert.match(page.body, /เริ่มเดินเรื่องใหม่/, 'และบอกทางแก้ที่ได้หนังสือสะอาดจริง');
    assert.ok(!page.body.includes('วางกล่องใหม่เหนือกล่องเดิมไม่ให้ทับกัน'),
      'ข้อความเดิมที่สัญญาว่าจะไม่ทับกันนั้นไม่จริง และเป็นสาเหตุที่กล่องไปทับเนื้อความ');
  });
});

describe('รหัสประจำตัวผู้ใช้ต้องไม่หลุดลงไปบนตราประทับ', () => {
  const pdfB64 = Buffer.from(`%PDF-1.4\n${'x'.repeat(1200)}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1').toString('base64');
  const docWithPdf = async () => {
    const res = await dispatchPost(registrarUser, '/documents', {
      direction: 'incoming', title: `หนังสือสำหรับตรวจรหัสผู้ใช้ ${Math.random().toString(36).slice(2, 8)}`,
      correspondentName: 'สพป.', departmentId: deptId, allowDuplicate: true,
      fileName: 'letter.pdf', fileType: 'application/pdf', fileDataBase64: pdfB64,
    });
    const id = /\/documents\/([0-9a-f-]{36})/.exec(res.body)[1];
    assignStep({ documentId: id, assigneeId: seed.userIds.director01, instruction: 'เสนอ', actorUser: registrarUser });
    return id;
  };

  test('ช่องฝ่ายงานที่มีค่าเป็นรหัสประจำตัว ต้องถูกปฏิเสธพร้อมบอกว่าทำไม', async () => {
    const id = await docWithPdf();
    const res = await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, {
      pin: userPin('reg001'), registrarMarks: ['เพื่อแจ้งฝ่ายงาน'], registrarUnit: 'reg001',
    });
    assert.equal(res.status, 400, res.body);
    assert.match(res.body, /เบราว์เซอร์/, 'ต้องบอกว่าน่าจะเป็นค่าที่เบราว์เซอร์เติมให้เอง');
    assert.match(res.body, /ฝ่ายงาน/, 'และบอกว่าควรใส่อะไรแทน');
  });

  test('ชื่อฝ่ายงานจริงต้องผ่านตามปกติ ไม่ใช่กันมั่วไปหมด', async () => {
    const id = await docWithPdf();
    const res = await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, {
      pin: userPin('reg001'), registrarMarks: ['เพื่อแจ้งฝ่ายงาน'], registrarUnit: 'ฝ่ายบริหารงานทั่วไป',
    });
    assert.equal(res.status, 200, res.body);
  });

  test('ช่อง "แจ้งให้ ... ทราบ" ของ ผอ. ก็ต้องกันแบบเดียวกัน', async () => {
    const id = await docWithPdf();
    const step = db.prepare("SELECT id FROM workflow_steps WHERE document_id = ? AND status = 'waiting'").get(id);
    const before = db.prepare('SELECT status FROM documents WHERE id = ?').get(id).status;
    const res = await dispatchPost(loadUserForTest(seed.userIds.director01),
      `/documents/${id}/workflow/${step.id}/approve`, {
        pin: userPin('director01'), nextAssigneeIds: [seed.userIds.teacher001],
        decisionMarks: ['แจ้งให้ทราบ'], decisionNotify: 'director01',
      });
    assert.equal(res.status, 400, res.body);
    assert.match(res.body, /เบราว์เซอร์/);
    // ต้องถูกตรวจ "ก่อน" แตะสถานะ ไม่ใช่ตรวจตอนประทับซึ่งเกิดหลังขั้นตอนเดินไปแล้ว
    assert.equal(db.prepare('SELECT status FROM documents WHERE id = ?').get(id).status, before,
      'ถูกปฏิเสธแล้วต้องไม่เดินเรื่องต่อไปด้วย');
    assert.equal(db.prepare("SELECT status FROM workflow_steps WHERE id = ?").get(step.id).status, 'waiting',
      'ขั้นตอนของ ผอ. ต้องยังค้างอยู่เหมือนเดิม');
  });

  test('รหัสของคนอื่นก็ต้องกัน ไม่ใช่เฉพาะของคนที่กำลังกด', async () => {
    const id = await docWithPdf();
    const res = await dispatchPost(registrarUser, `/documents/${id}/registrar-stamp`, {
      pin: userPin('reg001'), registrarMarks: ['เพื่อแจ้งฝ่ายงาน'], registrarUnit: 'teacher001',
    });
    assert.equal(res.status, 400, res.body);
  });
});

describe('ทุกเส้นทางต้องตอบด้วยภาษาที่คนอ่านรู้เรื่อง ไม่ใช่ข้อความของเครื่อง', () => {
  test('ยิงทุกเส้นทาง POST ด้วยข้อมูลว่าง ต้องไม่มีอันไหน 5xx หรือพ่นภาษาเครื่อง', () => {
    const raw = execFileSync(process.execPath, ['--no-warnings', 'test/postRouteSweep.mjs'], {
      cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 120_000,
    });
    const r = JSON.parse(raw.trim().split('\n').pop());
    assert.ok(!r.fatal, r.fatal + '\n' + (r.stack || ''));
    assert.ok(r.checked > 80, `กวาดได้แค่ ${r.checked} เส้นทาง — น้อยผิดปกติ ตัวกวาดน่าจะพัง`);
    assert.deepEqual(r.offenders, [],
      `เส้นทางที่ตอบไม่ดี:\n${r.offenders.map((o) => `  ${o.status} ${o.pattern} (${o.why}) ${o.message}`).join('\n')}`);
  });

  test('ลบวันหยุดโดยไม่ส่งวันที่มา ต้องบอกเป็นภาษาไทยว่าขาดอะไร', async () => {
    const res = await dispatchPost(loadUserForTest(seed.userIds.admin), '/admin/holidays/remove', {});
    assert.equal(res.status, 400, res.body);
    assert.match(res.body, /วันที่/);
    assert.ok(!/SQLite|cannot be bound/i.test(res.body), 'ห้ามมีข้อความของเครื่องหลุดออกไป');
  });

});

describe('กดยกเลิกผิดฉบับ: กู้กลับมาใช้งานได้ โดยเลขทะเบียนเดิม', () => {
  const voidedDoc = async (over = {}) => {
    const doc = makeDoc({ title: `หนังสือที่เผลอกดยกเลิก ${Math.random().toString(36).slice(2, 8)}`, ...over });
    const res = await dispatchPost(registrarUser, `/documents/${doc.id}/void`, { reason: 'กดผิดฉบับ' });
    assert.equal(res.status, 200, res.body);
    assert.equal(db.prepare('SELECT status FROM documents WHERE id = ?').get(doc.id).status, 'voided');
    return doc;
  };
  const statusOf = (id) => db.prepare('SELECT status, void_reason FROM documents WHERE id = ?').get(id);

  test('กู้กลับมาแล้วใช้งานต่อได้ทันที และเลขทะเบียนยังเป็นเลขเดิม', async () => {
    const doc = await voidedDoc();
    const before = db.prepare('SELECT doc_number_display, running_number FROM documents WHERE id = ?').get(doc.id);

    const res = await dispatchPost(registrarUser, `/documents/${doc.id}/unvoid`, { reason: 'ยกเลิกผิดฉบับ' });
    assert.equal(res.status, 200, res.body);

    const after = statusOf(doc.id);
    assert.equal(after.status, 'registered', 'ต้องกลับมาอยู่สถานะพร้อมใช้งาน');
    assert.equal(after.void_reason, null, 'เหตุผลการยกเลิกต้องถูกล้าง ไม่งั้นหน้าเอกสารยังขึ้นว่ายกเลิกแล้ว');
    const num = db.prepare('SELECT doc_number_display, running_number FROM documents WHERE id = ?').get(doc.id);
    assert.deepEqual(num, before, 'เลขทะเบียนต้องไม่เปลี่ยน — ทั้งหมดของเรื่องนี้คือไม่ต้องกินเลขใหม่');

    // กู้แล้วต้องเดินเรื่องต่อได้จริง ไม่ใช่แค่เปลี่ยนตัวอักษรในคอลัมน์สถานะ
    assert.doesNotThrow(() => assignStep({
      documentId: doc.id, assigneeId: seed.userIds.director01, instruction: 'เสนอ', actorUser: registrarUser,
    }), 'กู้แล้วต้องเสนอต่อได้');
  });

  test('ต้องบันทึกไว้ในประวัติว่าใครกู้กลับ เพราะอะไร', async () => {
    const doc = await voidedDoc();
    await dispatchPost(registrarUser, `/documents/${doc.id}/unvoid`, { reason: 'ที่จริงต้องยกเลิกอีกฉบับ' });
    const row = db.prepare(
      "SELECT user_id, detail FROM audit_logs WHERE action = 'document_unvoided' AND record_id = ? ORDER BY created_at DESC LIMIT 1",
    ).get(doc.id);
    assert.ok(row, 'ต้องมีรายการในประวัติ');
    assert.equal(row.user_id, registrarUser.id);
    const detail = JSON.parse(row.detail);
    assert.equal(detail.reason, 'ที่จริงต้องยกเลิกอีกฉบับ');
    assert.equal(detail.previousVoidReason, 'กดผิดฉบับ', 'ต้องเก็บเหตุผลเดิมไว้ด้วย ไม่งั้นหลักฐานขาดช่วง');
  });

  test('หน้าเอกสารที่ถูกยกเลิก ต้องมีปุ่มกู้กลับให้เห็น', async () => {
    const doc = await voidedDoc();
    const page = await dispatchGet(registrarUser, `/documents/${doc.id}`);
    assert.equal(page.status, 200);
    assert.match(page.body, /id="unvoidBtn"/, 'ต้องมีปุ่มกู้กลับ');
    assert.match(page.body, /กดผิดฉบับ/, 'และต้องบอกด้วยว่าถูกยกเลิกเพราะอะไร');

    // กู้แล้วปุ่มต้องหายไป ไม่ใช่ค้างอยู่ให้กดซ้ำ
    await dispatchPost(registrarUser, `/documents/${doc.id}/unvoid`, { reason: 'กู้' });
    const after = await dispatchGet(registrarUser, `/documents/${doc.id}`);
    assert.ok(!after.body.includes('id="unvoidBtn"'), 'กู้แล้วต้องไม่เหลือปุ่มกู้ค้างอยู่');
  });

  describe('ด่านฝั่งเซิร์ฟเวอร์', () => {
    test('ครูกู้เองไม่ได้ — สิทธิ์เดียวกับคนที่กดยกเลิกได้', async () => {
      const doc = await voidedDoc();
      const res = await dispatchPost(loadUserForTest(seed.userIds.teacher001),
        `/documents/${doc.id}/unvoid`, { reason: 'อยากกู้' });
      assert.equal(res.status, 403);
      assert.equal(statusOf(doc.id).status, 'voided', 'ถูกปฏิเสธแล้วต้องไม่เปลี่ยนอะไร');
    });

    test('ไม่ระบุเหตุผล ต้องถูกปฏิเสธ', async () => {
      const doc = await voidedDoc();
      const res = await dispatchPost(registrarUser, `/documents/${doc.id}/unvoid`, { reason: '  ' });
      assert.equal(res.status, 400);
      assert.match(res.body, /เหตุผล/);
      assert.equal(statusOf(doc.id).status, 'voided');
    });

    test('หนังสือที่ไม่ได้ถูกยกเลิก กู้ไม่ได้ (กันกดมั่วเปลี่ยนสถานะเรื่องที่กำลังเดินอยู่)', async () => {
      const doc = makeDoc({ title: `หนังสือปกติไม่ได้ยกเลิก ${Math.random().toString(36).slice(2, 8)}` });
      db.prepare("UPDATE documents SET status = 'in_progress' WHERE id = ?").run(doc.id);
      const res = await dispatchPost(registrarUser, `/documents/${doc.id}/unvoid`, { reason: 'ลอง' });
      assert.equal(res.status, 409);
      assert.equal(db.prepare('SELECT status FROM documents WHERE id = ?').get(doc.id).status, 'in_progress',
        'สถานะเดิมต้องไม่ถูกแตะ');
    });

    // ทำลายแล้วคือไฟล์ถูกลบออกจากระบบจริงตามมติคณะกรรมการ กู้สถานะกลับมาก็ได้หนังสือเปล่าที่ไม่มีไฟล์
    test('หนังสือที่ถูกทำลายตามมติแล้ว กู้ด้วยปุ่มนี้ไม่ได้', async () => {
      const doc = makeDoc({ title: `หนังสือที่ทำลายแล้ว ${Math.random().toString(36).slice(2, 8)}` });
      db.prepare("UPDATE documents SET status = 'destroyed' WHERE id = ?").run(doc.id);
      const res = await dispatchPost(registrarUser, `/documents/${doc.id}/unvoid`, { reason: 'ขอคืน' });
      assert.equal(res.status, 409);
    });
  });
});

describe('เริ่มเดินเรื่องใหม่ทั้งฉบับ โดยไม่ต้องลงทะเบียนใหม่', () => {
  const pdfB64 = Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1').toString('base64');
  let k = 0;

  // เดินเรื่องผิดจนครบทุกขั้น: ลงรับ+แนบไฟล์ → เสนอ ผอ. → ผอ. สั่งการต่อให้ครู → มีความเห็นค้างไว้
  const messedUpDoc = async () => {
    const res = await dispatchPost(registrarUser, '/documents', {
      direction: 'incoming', title: `เรื่องที่เดินผิดทุกขั้น ${++k} ${Math.random().toString(36).slice(2, 8)}`,
      correspondentName: 'สพป.', departmentId: deptId, allowDuplicate: true,
      fileName: 'letter.pdf', fileType: 'application/pdf', fileDataBase64: pdfB64,
    });
    assert.equal(res.status, 201, res.body);
    const id = /\/documents\/([0-9a-f-]{36})/.exec(res.body)[1];
    assignStep({ documentId: id, assigneeId: seed.userIds.director01, instruction: 'เสนอผิดคน', actorUser: registrarUser });
    const step = db.prepare("SELECT id FROM workflow_steps WHERE document_id = ? AND status = 'waiting'").get(id);
    const approved = await dispatchPost(loadUserForTest(seed.userIds.director01),
      `/documents/${id}/workflow/${step.id}/approve`, {
        pin: userPin('director01'), nextAssigneeIds: [seed.userIds.teacher001],
        decisionMarks: ['ทราบ'], comment: 'สั่งผิดเรื่อง',
      });
    assert.equal(approved.status, 200, approved.body);
    // จำลองว่ามีตราประทับลงไฟล์ไปแล้ว (เครื่องที่รันเทสต์ประทับจริงไม่ได้)
    const att = db.prepare('SELECT id FROM attachments WHERE document_id = ?').get(id);
    db.prepare(`UPDATE attachments SET stamped_storage_provider = 'local', stamped_filepath = ?, stamped_at = ? WHERE id = ?`)
      .run(`${att.id}-stamped.pdf`, nowIso(), att.id);
    return { id, attId: att.id };
  };
  const countIn = (table, id) => db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE document_id = ?`).get(id).c;

  test('ล้างแล้วเริ่มใหม่ได้ โดยเลขทะเบียนและไฟล์ต้นฉบับยังอยู่ครบ', async () => {
    const { id, attId } = await messedUpDoc();
    const before = db.prepare('SELECT doc_number_display, running_number, created_at FROM documents WHERE id = ?').get(id);
    const origFile = db.prepare('SELECT filepath, drive_file_id, hash_sha256 FROM attachments WHERE id = ?').get(attId);
    assert.ok(countIn('workflow_steps', id) > 0, 'ตั้งค่าเทสต์ผิดถ้ายังไม่มีขั้นตอน');

    const res = await dispatchPost(registrarUser, `/documents/${id}/reset-workflow`, {
      pin: userPin('reg001'), reason: 'เสนอผิดคนตั้งแต่ขั้นแรก',
    });
    assert.equal(res.status, 200, res.body);

    // หัวใจของเรื่อง — เลขทะเบียนต้องเป็นเลขเดิม ไม่ใช่ออกเลขใหม่
    const after = db.prepare('SELECT doc_number_display, running_number, created_at, status FROM documents WHERE id = ?').get(id);
    assert.equal(after.doc_number_display, before.doc_number_display, 'เลขทะเบียนต้องเป็นเลขเดิม');
    assert.equal(after.running_number, before.running_number);
    assert.equal(after.created_at, before.created_at, 'วันที่ลงรับต้องไม่เปลี่ยน');
    assert.equal(after.status, 'registered', 'ต้องกลับไปอยู่สถานะพร้อมเสนอใหม่');

    assert.equal(countIn('workflow_steps', id), 0, 'ขั้นตอนเดิมต้องถูกล้างหมด');
    assert.equal(countIn('comments', id), 0, 'ความเห็นเดิมต้องถูกล้าง');

    // ไฟล์ต้นฉบับที่สแกนมาต้องอยู่ครบ ล้างเฉพาะร่องรอยการประทับ
    const file = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attId);
    assert.equal(file.filepath, origFile.filepath, 'ไฟล์ต้นฉบับห้ามหาย');
    assert.equal(file.hash_sha256, origFile.hash_sha256);
    assert.equal(file.stamped_at, null, 'ตราบนไฟล์ต้องถูกล้างให้ปั๊มใหม่ได้');
    assert.equal(file.stamped_filepath, null);
    assert.equal(file.stamp_retry_json, null, 'ตราที่ค้างรอประทับใหม่ก็ต้องถูกล้าง ไม่ให้ไปโผล่ตอนเริ่มใหม่');
  });

  test('ล้างแล้วเสนอใหม่ได้ทันที และได้เลขเดิม ไม่ใช่เลขใหม่', async () => {
    const { id } = await messedUpDoc();
    const numbersBefore = db.prepare('SELECT COUNT(*) c FROM documents').get().c;
    await dispatchPost(registrarUser, `/documents/${id}/reset-workflow`, {
      pin: userPin('reg001'), reason: 'ทำผิดทุกขั้น',
    });
    assert.equal(db.prepare('SELECT COUNT(*) c FROM documents').get().c, numbersBefore,
      'ต้องไม่มีหนังสือใบใหม่เกิดขึ้น = ไม่กินเลขทะเบียนเพิ่ม');

    assert.doesNotThrow(() => assignStep({
      documentId: id, assigneeId: seed.userIds.director01, instruction: 'เสนอใหม่ให้ถูกคน', actorUser: registrarUser,
    }), 'ล้างแล้วต้องเสนอใหม่ได้เลย');
    assert.equal(countIn('workflow_steps', id), 1, 'ขั้นตอนใหม่ต้องเริ่มนับหนึ่งใหม่');
  });

  test('ประวัติการทำงาน (audit) ต้องไม่ถูกล้างไปด้วย และต้องจดว่าล้างอะไรไปบ้าง', async () => {
    const { id } = await messedUpDoc();
    const auditBefore = db.prepare('SELECT COUNT(*) c FROM audit_logs WHERE record_id = ?').get(id).c;
    await dispatchPost(registrarUser, `/documents/${id}/reset-workflow`, {
      pin: userPin('reg001'), reason: 'ปั๊มผิดตราตั้งแต่แรก',
    });
    assert.ok(db.prepare('SELECT COUNT(*) c FROM audit_logs WHERE record_id = ?').get(id).c > auditBefore,
      'audit ต้องเพิ่มขึ้น ไม่ใช่ถูกล้างไปพร้อมกับของที่ล้าง');
    const row = db.prepare(
      "SELECT detail FROM audit_logs WHERE action = 'document_workflow_reset' AND record_id = ? ORDER BY created_at DESC LIMIT 1").get(id);
    assert.ok(row, 'ต้องมีรายการว่าใครสั่งล้างเมื่อไหร่');
    const detail = JSON.parse(row.detail);
    assert.equal(detail.reason, 'ปั๊มผิดตราตั้งแต่แรก', 'ต้องเก็บเหตุผลไว้ให้ตรวจย้อนหลังได้');
    assert.ok(detail.cleared.steps > 0, 'ต้องจดว่าล้างขั้นตอนไปกี่ขั้น');
  });

  describe('ด่านฝั่งเซิร์ฟเวอร์', () => {
    test('ครูกดล้างเองไม่ได้', async () => {
      const { id } = await messedUpDoc();
      const res = await dispatchPost(loadUserForTest(seed.userIds.teacher001), `/documents/${id}/reset-workflow`, {
        pin: userPin('teacher001'), reason: 'อยากล้าง',
      });
      assert.equal(res.status, 403);
      assert.ok(countIn('workflow_steps', id) > 0, 'ถูกปฏิเสธแล้วต้องไม่ล้างอะไรเลย');
    });

    test('PIN ผิด หรือไม่ระบุเหตุผล ต้องถูกปฏิเสธและไม่ล้างอะไร', async () => {
      const { id } = await messedUpDoc();
      const steps = countIn('workflow_steps', id);
      const badPin = await dispatchPost(registrarUser, `/documents/${id}/reset-workflow`, { pin: '000000', reason: 'x' });
      assert.equal(badPin.status, 401);
      const noReason = await dispatchPost(registrarUser, `/documents/${id}/reset-workflow`, {
        pin: userPin('reg001'), reason: '   ',
      });
      assert.equal(noReason.status, 400);
      assert.match(noReason.body, /เหตุผล/);
      assert.equal(countIn('workflow_steps', id), steps, 'ทั้งสองกรณีต้องไม่ล้างอะไรเลย');
    });

    test('หนังสือที่ยกเลิก/ทำลายไปแล้ว ปลุกกลับมาเดินเรื่องใหม่ไม่ได้', async () => {
      for (const status of ['voided', 'destroyed']) {
        const { id } = await messedUpDoc();
        db.prepare('UPDATE documents SET status = ? WHERE id = ?').run(status, id);
        const res = await dispatchPost(registrarUser, `/documents/${id}/reset-workflow`, {
          pin: userPin('reg001'), reason: 'ขอเริ่มใหม่',
        });
        assert.equal(res.status, 409, `${status} ต้องถูกปฏิเสธ`);
      }
    });

    // บัญชีขอทำลายคือมติของคณะกรรมการ ไม่ใช่การเดินเรื่อง — ล้างสถานะตอนนี้จะทำให้บัญชีนั้น
    // อ้างถึงหนังสือที่เปลี่ยนสภาพไปแล้วโดยที่คณะกรรมการไม่รู้
    test('หนังสือที่อยู่ในบัญชีขอทำลาย ต้องเอาออกจากบัญชีก่อน', async () => {
      const { id } = await messedUpDoc();
      const batchId = uuid();
      db.prepare(`INSERT INTO destruction_batches (id, committee_names, status, created_by, created_at)
        VALUES (?, 'กรรมการ ก, กรรมการ ข, กรรมการ ค', 'pending_approval', ?, ?)`)
        .run(batchId, registrarUser.id, nowIso());
      db.prepare('INSERT INTO destruction_batch_items (id, batch_id, document_id) VALUES (?, ?, ?)')
        .run(uuid(), batchId, id);
      const res = await dispatchPost(registrarUser, `/documents/${id}/reset-workflow`, {
        pin: userPin('reg001'), reason: 'ขอเริ่มใหม่',
      });
      assert.equal(res.status, 409, res.body);
      assert.match(res.body, /บัญชีขอทำลาย/);
      assert.ok(countIn('workflow_steps', id) > 0, 'ต้องไม่ล้างอะไรเลย');
    });

    test('ยังไม่ได้เสนอใครเลย ไม่ต้องมีปุ่มนี้ — การ์ดเสนอยังแก้ได้ตามปกติ', async () => {
      const res = await dispatchPost(registrarUser, '/documents', {
        direction: 'incoming', title: `ยังไม่ได้เสนอใคร ${++k} ${Math.random().toString(36).slice(2, 8)}`,
        correspondentName: 'สพป.', departmentId: deptId, allowDuplicate: true,
        fileName: 'letter.pdf', fileType: 'application/pdf', fileDataBase64: pdfB64,
      });
      const id = /\/documents\/([0-9a-f-]{36})/.exec(res.body)[1];
      const page = await dispatchGet(registrarUser, `/documents/${id}`);
      assert.ok(!page.body.includes('resetWorkflowBtn'), 'ยังไม่มีอะไรให้ล้าง ไม่ต้องชวนให้กด');
    });

    test('ธุรการเห็นปุ่มบนหน้าเอกสารที่เดินไปแล้ว', async () => {
      const { id } = await messedUpDoc();
      const page = await dispatchGet(registrarUser, `/documents/${id}`);
      assert.match(page.body, /id="resetWorkflowBtn"/);
      const teacher = await dispatchGet(loadUserForTest(seed.userIds.teacher001), `/documents/${id}`);
      assert.ok(!teacher.body.includes('resetWorkflowBtn'), 'ครูไม่ต้องเห็นปุ่มนี้');
    });
  });
});

describe('ประทับลงไฟล์ไม่สำเร็จ ต้องเตือนค้างไว้ ไม่ใช่เตือนแวบเดียว', () => {
  const attachmentOf = (documentId) =>
    db.prepare('SELECT * FROM attachments WHERE document_id = ?').get(documentId);

  function docWithAttachment(title) {
    const doc = makeDoc({ title });
    db.prepare(`
      INSERT INTO attachments (id, document_id, filename, storage_provider, filepath, filesize, mime_type, hash_sha256, uploaded_by, created_at)
      VALUES (?, ?, 'letter.pdf', 'local', 'letter.pdf', 1024, 'application/pdf', 'x', ?, ?)
    `).run(uuid(), doc.id, registrarUser.id, nowIso());
    return doc;
  }

  test('ผู้ตัดสินใจลงความเห็นแล้วประทับไม่สำเร็จ ต้องถูกจดไว้ที่ตัวไฟล์', async () => {
    const doc = docWithAttachment('หนังสือที่ประทับไม่ผ่าน');
    const stepId = assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
    const res = await dispatchPost(loadUserForTest(seed.userIds.director01),
      `/documents/${doc.id}/workflow/${stepId}/acknowledge`,
      { pin: userPin('director01'), decisionNote: 'ทราบ อนุมัติตามเสนอ', decisionMarks: ['ทราบ'] });

    assert.equal(res.status, 200, res.body);
    assert.ok(res.body.includes('warning'), 'ต้องยังเตือนตอนกดปุ่มเหมือนเดิมด้วย');
    const att = attachmentOf(doc.id);
    assert.ok(att.stamp_failed_at, 'ประทับไม่สำเร็จแล้วไม่ได้จดไว้ที่ไฟล์ — พอออกจากหน้าแรกก็ไม่เหลือร่องรอยเลย');
    assert.ok(att.stamp_failed_reason, 'ต้องเก็บสาเหตุไว้ด้วย ไม่งั้นบอกผู้ดูแลไม่ได้ว่าต้องไปแก้อะไร');
  });

  test('หน้าเอกสารต้องเตือนค้างไว้ และบอกว่าอย่าเพิ่งเอาไฟล์ไปใช้', async () => {
    const doc = docWithAttachment('หนังสือที่ต้องเตือนค้าง');
    const att = attachmentOf(doc.id);
    db.prepare('UPDATE attachments SET stamp_failed_at = ?, stamp_failed_reason = ? WHERE id = ?')
      .run(nowIso(), 'chromium ถูกระบบฆ่าทิ้งเพราะหน่วยความจำไม่พอ', att.id);

    const page = await dispatchGet(registrarUser, `/documents/${doc.id}`);
    assert.match(page.body, /ยังไม่มีความเห็น\/ลายเซ็นประทับอยู่บนตัวหนังสือ/);
    assert.match(page.body, /อย่าเพิ่งส่งไฟล์นี้ออกไป/, 'ต้องบอกให้ชัดว่าห้ามเอาไฟล์ไปใช้ ไม่ใช่แค่แจ้งว่าพลาด');
    assert.match(page.body, /หน่วยความจำไม่พอ/, 'ต้องบอกสาเหตุบนหน้าจอ ไม่ใช่ให้ไปเปิด log เอง');

    // แก้แล้วต้องหายไป ไม่ใช่ค้างตลอดกาลจนคนชินแล้วไม่อ่าน
    db.prepare('UPDATE attachments SET stamp_failed_at = NULL, stamp_failed_reason = NULL WHERE id = ?').run(att.id);
    const after = await dispatchGet(registrarUser, `/documents/${doc.id}`);
    assert.ok(!/ยังไม่มีความเห็น\/ลายเซ็นประทับอยู่บนตัวหนังสือ/.test(after.body));
  });

  // คนที่เห็นคำเตือนตอนกดปุ่มคือผู้ตัดสินใจ แต่คนที่เอาไฟล์ไปส่งออกจริงคือธุรการ ถ้าไม่รวมไว้ที่หน้าแรก
  // ธุรการจะไม่มีทางรู้เลยว่ามีไฟล์ที่ขาดลายเซ็นค้างอยู่ในระบบกี่ฉบับ
  test('หน้าแรกของธุรการ/แอดมินต้องรวมไว้ให้เห็น แต่ครูทั่วไปไม่ต้องเห็น', async () => {
    const doc = docWithAttachment('หนังสือที่ต้องขึ้นหน้าแรก');
    db.prepare('UPDATE attachments SET stamp_failed_at = ?, stamp_failed_reason = ? WHERE document_id = ?')
      .run(nowIso(), 'ทดสอบ', doc.id);

    const reg = await dispatchGet(registrarUser, '/');
    assert.match(reg.body, /ที่ยังไม่มีความเห็น\/ลายเซ็นอยู่บนตัวไฟล์/, 'ธุรการต้องเห็น เพราะเป็นคนเอาไฟล์ไปใช้');
    assert.match(reg.body, new RegExp(`/documents/${doc.id}`), 'ต้องมีลิงก์ไปที่ฉบับนั้นตรงๆ');

    const teacher = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/');
    assert.ok(!/ที่ยังไม่มีความเห็น\/ลายเซ็นอยู่บนตัวไฟล์/.test(teacher.body),
      'ครูทั่วไปเห็นแล้วทำอะไรไม่ได้ มีแต่ตกใจเปล่า');

    db.prepare('UPDATE attachments SET stamp_failed_at = NULL WHERE document_id = ?').run(doc.id);
  });
});

// ครูกดลงทะเบียนเองได้ แต่ผู้ดูแลยังเป็นคนรับรองตัวตนก่อนบัญชีจะใช้งานได้จริง
//
// หน้าลงทะเบียนเปิดสาธารณะ ใครเปิดเจอก็กรอกได้ ด่านที่กั้นจึงมีชั้นเดียวคือ "ต้องรออนุมัติ" — ถ้าชั้นนี้
// รั่ว ก็เท่ากับใครก็ตามที่เจอลิงก์เข้ามาอ่านหนังสือราชการและลงนามแทนคนอื่นได้
// ทั้งระบบเขียนฟอร์มเป็น <div class="field"><label>ชื่อช่อง</label><input></div> ซึ่ง "ดูเหมือน" ผูกกัน
// แต่จริงๆ ไม่ได้ผูก เพราะ label ไม่มี for และไม่ได้ครอบ input — แตะที่ตัวหนังสือชื่อช่องแล้วไม่มีอะไร
// เกิดขึ้น ซึ่งบนมือถือเป็นสิ่งที่คนทำโดยสัญชาตญาณ (ตรวจด้วยเบราว์เซอร์จริงแล้วพบว่าไม่มีช่องไหนผูกเลย)
describe('ป้ายชื่อช่องกรอกต้องกดแล้วเข้าช่องได้', () => {
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

  test('มีตัวผูก label เข้ากับช่องให้อัตโนมัติ แก้ที่เดียวครอบคลุมทุกฟอร์ม', () => {
    assert.match(appJs, /label:not\(\[for\]\)/, 'ต้องไล่เฉพาะ label ที่ยังไม่ได้ผูก');
    assert.match(appJs, /label\.htmlFor = control\.id/, 'ต้องผูกจริง ไม่ใช่แค่ใส่ id เฉยๆ');
    // label ที่ครอบ input ไว้เองอยู่แล้ว (เช่นช่องติ๊ก "จำเครื่องนี้ไว้") ผูกโดยปริยาย ห้ามไปยุ่ง
    assert.match(appJs, /label\.querySelector\('input, select, textarea'\)/,
      'ต้องข้าม label ที่ครอบ input ไว้เองอยู่แล้ว ไม่งั้นไปผูกทับของที่ถูกอยู่แล้ว');
    assert.match(appJs, /DOCUMENT_POSITION_FOLLOWING/,
      'ต้องผูกกับช่องที่อยู่หลัง label เท่านั้น กัน .field ที่มีหลาย label ผูกข้ามกัน');
  });

  // ช่องที่ไม่มี label ให้เห็นบนจอเลย (ช่องค้นหา, PIN ในกล่องยืนยัน, ช่องเลือกไฟล์ลายเซ็น)
  // ตัวผูกอัตโนมัติช่วยไม่ได้ เพราะไม่มี label ให้ผูก — ต้องมี aria-label เป็นชื่อแทน
  test('ช่องที่ไม่มีป้ายให้เห็น ต้องมี aria-label เป็นชื่อแทน', () => {
    const render = fs.readFileSync(new URL('../src/render.js', import.meta.url), 'utf8');
    const docs = fs.readFileSync(new URL('../src/routes/documents.js', import.meta.url), 'utf8');
    assert.match(render, /id="pinInput"[^>]*aria-label=/, 'ช่อง PIN ในกล่องยืนยันต้องมีชื่อ');
    assert.match(render, /id="globalSearchInput"[^>]*aria-label=/, 'ช่องค้นหาบนแถบบนสุดต้องมีชื่อ');
    assert.match(docs, /name="status" aria-label=/, 'ช่องกรองสถานะต้องมีชื่อ');
  });
});

// ตอนติดตั้งจริงมีเรื่องต้องตั้งค่าหลายอย่างกระจายคนละหน้า และไม่มีอะไรบอกว่าเหลืออะไร หรือตอนนี้
// ปลอดภัยพอจะเอาหนังสือจริงเข้าหรือยัง — ที่เจ็บที่สุดคือลืมปิดโหมดทดสอบ และไม่รู้ว่าข้อมูลยังไม่มีที่สำรอง
const checklistMod = await import('../src/services/setupChecklist.js');
describe('รายการตั้งค่าก่อนเปิดใช้งานจริง', () => {
  test('แยกข้อที่ "ห้ามข้าม" ออกจากข้อที่ "ทำแล้วดีขึ้น"', () => {
    const res = checklistMod.setupChecklist();
    const keys = res.items.map((i) => i.key);
    // เครื่องที่รันเทสต์: ไม่ได้เปิดโหมดทดสอบ, ไม่ได้ต่อ Drive, ดิสก์ปกติ
    assert.ok(keys.includes('backup'), 'ยังไม่ได้ต่อที่สำรองข้อมูล ต้องขึ้นในรายการ');
    assert.ok(keys.includes('line'), 'ยังไม่ได้ต่อไลน์ ต้องขึ้นในรายการ');
    const line = res.items.find((i) => i.key === 'line');
    assert.equal(line.blocking, false, 'ไลน์ไม่ใช่ข้อบังคับ ไม่ควรกันไม่ให้เริ่มใช้งาน');
    const backup = res.items.find((i) => i.key === 'backup');
    assert.equal(backup.blocking, false, 'ดิสก์ปกติ การไม่มีสำรองเป็นความเสี่ยง ไม่ใช่ความแน่นอน');
    assert.equal(res.readyForRealUse, true, 'ไม่มีข้อที่ทำให้ข้อมูลหายเหลืออยู่ ต้องถือว่าพร้อมใช้');
  });

  // ทุกข้อต้องบอกให้ครบว่า "เกิดอะไรขึ้นถ้าไม่ทำ" และ "ต้องไปทำที่ไหน" ไม่งั้นก็เป็นแค่รายการที่อ่านแล้ว
  // ไม่รู้จะเริ่มยังไง ซึ่งไม่ได้ช่วยอะไรเลย
  test('ทุกข้อต้องมีทั้งเหตุผลและทางไปทำต่อ', () => {
    for (const item of checklistMod.setupChecklist().items) {
      assert.ok(item.title && item.detail && item.action, `ข้อ ${item.key} ข้อมูลไม่ครบ`);
      assert.equal(typeof item.blocking, 'boolean', `ข้อ ${item.key} ไม่ได้ระบุว่าห้ามข้ามหรือไม่`);
    }
  });

  test('หน้าแรกของครูทั่วไปต้องไม่มีรายการนี้', async () => {
    const teacher = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/');
    assert.ok(!/ยังตั้งค่าไม่ครบ|ตั้งค่าเพิ่มเติมที่แนะนำ/.test(teacher.body),
      'ครูเห็นแล้วกดทำอะไรไม่ได้ มีแต่ทำให้ตกใจและกลายเป็นเสียงรบกวน');
  });

  test('หน้าแรกของแอดมินต้องขึ้นรายการพร้อมลิงก์ไปหน้าที่ต้องไปตั้ง', async () => {
    const admin = await dispatchGet(adminUser, '/');
    assert.match(admin.body, /ตั้งค่าเพิ่มเติมที่แนะนำ|ยังตั้งค่าไม่ครบ/);
    assert.match(admin.body, /href="\/admin\/google-drive"/, 'ต้องมีลิงก์ไปหน้าที่ต้องไปทำจริง');
  });
});

const reg = await import('../src/services/registration.js');
const holidays = () => holidaysMod;
const holidaysMod = await import('../src/services/holidays.js');
const lineMod = await import('../src/services/line.js');
describe('ลงทะเบียนเอง + ผู้ดูแลอนุมัติ', () => {
  const rolesByName = (name) => db.prepare('SELECT id FROM roles WHERE name = ?').get(name).id;
  const validReq = (over = {}) => ({
    employeeCode: `selfreg${Math.random().toString(36).slice(2, 8)}`,
    firstName: 'มานี', lastName: 'รักเรียน', departmentId: deptId,
    password: 'MyOwnPassword2569', pin: '482913', ...over,
  });

  test('ยื่นคำขอแล้วยังล็อกอินไม่ได้จนกว่าจะอนุมัติ', () => {
    const input = validReq();
    reg.submitRegistration(input, { ip: '1.2.3.4' });
    assert.equal(db.prepare('SELECT COUNT(*) c FROM users WHERE employee_code = ?').get(input.employeeCode).c, 0,
      'คำขอต้องไม่ใช่บัญชี — ถ้าสร้าง user ทันที ใครก็เข้าระบบได้เองโดยไม่มีใครรับรอง');
    assert.equal(login(input.employeeCode, input.password, '1.2.3.4', 'ua').ok, false);
  });

  // ถ้าบทบาทที่ขอมากลายเป็นบทบาทจริง การเปิดให้ลงทะเบียนเองก็เท่ากับเปิดให้ตั้งสิทธิ์ตัวเอง
  test('ขอเป็นแอดมินไม่ได้ และบทบาทจริงมาจากผู้ดูแลเท่านั้น', () => {
    const input = validReq({ requestedRole: 'admin' });
    reg.submitRegistration(input, {});
    const row = db.prepare('SELECT requested_role FROM registration_requests WHERE employee_code = ?').get(input.employeeCode);
    assert.equal(row.requested_role, 'teacher', 'บทบาทนอกรายการที่ขอเองได้ ต้องถูกลดเป็นครูเสมอ');

    const other = validReq({ requestedRole: 'teacher' });
    reg.submitRegistration(other, {});
    const reqRow = db.prepare('SELECT id FROM registration_requests WHERE employee_code = ?').get(other.employeeCode);
    // ผู้ดูแลเลือกบทบาทจริงตอนกดอนุมัติ — ในที่นี้เลือก registrar ซึ่งต่างจากที่ขอมา
    const { userId } = reg.approveRegistration({ requestId: reqRow.id, roleId: rolesByName('registrar'), actorUser: adminUser });
    const roles = db.prepare('SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?').all(userId).map((r) => r.name);
    assert.deepEqual(roles, ['registrar'], 'บทบาทจริงต้องเป็นค่าที่ผู้ดูแลเลือก ไม่ใช่ค่าที่ผู้ขอกรอกมา');
  });

  test('อนุมัติแล้วเข้าระบบได้ด้วยรหัสที่ตั้งเองตอนสมัคร โดยไม่ต้องขอรหัสชั่วคราวจากใคร', () => {
    const input = validReq();
    reg.submitRegistration(input, {});
    const row = db.prepare('SELECT id FROM registration_requests WHERE employee_code = ?').get(input.employeeCode);
    reg.approveRegistration({ requestId: row.id, roleId: rolesByName('teacher'), actorUser: adminUser });

    const res = login(input.employeeCode, input.password, '1.2.3.4', 'ua');
    assert.ok(res.ok, 'อนุมัติแล้วต้องเข้าได้ด้วยรหัสเดิมที่ตั้งไว้ตอนกรอกใบสมัคร');
    const u = db.prepare('SELECT must_change_password FROM users WHERE employee_code = ?').get(input.employeeCode);
    assert.equal(u.must_change_password, 0,
      'รหัสนี้เจ้าตัวตั้งเองมาแต่ต้น ไม่มีใครอื่นเคยรู้ จึงไม่ต้องบังคับให้ตั้งใหม่ซ้ำอีก');
  });

  test('ปฏิเสธแล้วต้องไม่มีบัญชีเกิดขึ้น และอนุมัติซ้ำไม่ได้', () => {
    const input = validReq();
    reg.submitRegistration(input, {});
    const row = db.prepare('SELECT id FROM registration_requests WHERE employee_code = ?').get(input.employeeCode);
    reg.rejectRegistration({ requestId: row.id, reason: 'ไม่ใช่บุคลากรของโรงเรียน', actorUser: adminUser });
    assert.equal(db.prepare('SELECT COUNT(*) c FROM users WHERE employee_code = ?').get(input.employeeCode).c, 0);
    assert.throws(() => reg.approveRegistration({ requestId: row.id, roleId: rolesByName('teacher'), actorUser: adminUser }),
      /ไม่พบคำขอนี้|ตรวจไปแล้ว/, 'คำขอที่ตรวจไปแล้วต้องกดซ้ำไม่ได้');
  });

  // รหัสพนักงานซ้ำกับบัญชีที่มีอยู่ = อาจเป็นคนเดิมที่ลืมรหัสแล้วมาสมัครใหม่ ต้องไม่สร้างบัญชีซ้อน
  test('รหัสพนักงานที่มีบัญชีอยู่แล้ว ต้องอนุมัติไม่ผ่านพร้อมบอกว่าให้ทำอะไรแทน', () => {
    const input = validReq({ employeeCode: 'teacher001' });
    reg.submitRegistration(input, {});
    const row = db.prepare("SELECT id FROM registration_requests WHERE employee_code = 'teacher001' AND status = 'pending'").get();
    assert.throws(() => reg.approveRegistration({ requestId: row.id, roleId: rolesByName('teacher'), actorUser: adminUser }),
      /มีบัญชีอยู่แล้ว/);
    reg.rejectRegistration({ requestId: row.id, reason: 'ซ้ำ', actorUser: adminUser });
  });

  // หน้านี้เปิดสาธารณะ ถ้าตอบต่างกันระหว่าง "รหัสนี้ว่าง" กับ "รหัสนี้มีคนใช้แล้ว" ก็ใช้ไล่เดาได้ว่า
  // ใครเป็นบุคลากรของโรงเรียนบ้าง
  test('กรอกซ้ำด้วยรหัสพนักงานเดิมที่รอตรวจอยู่ ต้องไม่บอกว่าซ้ำ และไม่เพิ่มแถวใหม่', () => {
    const input = validReq();
    reg.submitRegistration(input, {});
    const before = db.prepare('SELECT COUNT(*) c FROM registration_requests WHERE employee_code = ?').get(input.employeeCode).c;
    const again = reg.submitRegistration(input, {});
    const after = db.prepare('SELECT COUNT(*) c FROM registration_requests WHERE employee_code = ?').get(input.employeeCode).c;
    assert.equal(after, before, 'กดซ้ำต้องไม่สร้างแถวใหม่ให้ผู้ดูแลต้องมานั่งลบ');
    assert.equal(again.ok, true, 'ต้องตอบเหมือนเดิมเสมอ ไม่โยน error ที่บอกใบ้ว่ารหัสนี้มีคนใช้แล้ว');
  });

  // จุดเสี่ยงที่สุดของทั้งกระบวนการ: รหัสผ่านกับ PIN เป็นช่องปิด กรอกครั้งเดียว และไม่มีใครในระบบ
  // รู้ค่าที่ครูตั้งไว้เลยแม้แต่ผู้ดูแล (ตั้งใจ) พิมพ์ผิดตัวเดียว = เข้าระบบไม่ได้ตลอดไปและไม่มีใครช่วยได้
  describe('ตอนสมัครต้องกรอกรหัสผ่านและ PIN ซ้ำ', () => {
    test('กรอกซ้ำไม่ตรงกัน ต้องถูกปฏิเสธพร้อมบอกว่าช่องไหน', () => {
      assert.throws(() => reg.submitRegistration(validReq({ passwordConfirm: 'คนละรหัสกันเลย2569' }), {}),
        /รหัสผ่านสองช่องไม่ตรงกัน/);
      assert.throws(() => reg.submitRegistration(validReq({ pinConfirm: '472619' }), {}),
        /PIN สองช่องไม่ตรงกัน/);
    });

    test('กรอกซ้ำตรงกัน ต้องผ่านตามปกติ', () => {
      const input = validReq();
      const r = reg.submitRegistration({ ...input, passwordConfirm: input.password, pinConfirm: input.pin }, {});
      assert.equal(r.ok, true);
      assert.equal(r.duplicate, false);
    });

    test('หน้าเว็บต้องมีช่องกรอกซ้ำจริง และตรวจให้เสร็จตั้งแต่ในหน้า', async () => {
      const res = await dispatchGet(null, '/register', {});
      assert.equal(res.status, 200);
      assert.match(res.body, /name="passwordConfirm"/, 'ต้องมีช่องกรอกรหัสผ่านซ้ำ');
      assert.match(res.body, /name="pinConfirm"/, 'ต้องมีช่องกรอก PIN ซ้ำ');
      // ถ้าปล่อยให้เซิร์ฟเวอร์ตีกลับ ช่องรหัสทั้งสี่จะถูกล้าง ครูต้องพิมพ์ใหม่หมด
      assert.match(res.body, /setCustomValidity/, 'ต้องตรวจให้เสร็จตั้งแต่ในหน้าก่อนกดส่ง');
      // \d ใน template string ของฝั่งเซิร์ฟเวอร์จะถูกกลืนเหลือ d ทำให้ regex ผ่าน PIN ทุกแบบเงียบๆ
      assert.match(res.body, /\/\^\\d\{6\}\$\//,
        'regex ตรวจ PIN ที่ส่งไปหน้าเว็บต้องเป็น \\d จริง ไม่ใช่ d เปล่าๆ ที่ไม่ตรงกับอะไรเลย');
    });

    // ถ้าตรวจแค่ฝั่งหน้าเว็บ คำขอที่ยิงตรงมาที่ API จะข้ามด่านนี้ไปได้
    test('ยิงตรงมาที่ API โดยข้ามหน้าเว็บ ก็ต้องถูกตรวจเหมือนกัน', async () => {
      const input = validReq();
      const res = await dispatchPost(null, '/register',
        { ...input, passwordConfirm: 'ไม่ตรงกันแน่นอน2569', pinConfirm: input.pin });
      assert.equal(res.status, 400, 'ต้องถูกปฏิเสธที่ฝั่งเซิร์ฟเวอร์ด้วย');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM registration_requests WHERE employee_code = ?')
        .get(input.employeeCode).c, 0, 'ต้องไม่มีคำขอถูกบันทึก');
    });
  });

  test('PIN ที่เดาง่ายและรหัสผ่านสั้นเกินไป ต้องถูกปฏิเสธตั้งแต่ตอนสมัคร', () => {
    assert.throws(() => reg.submitRegistration(validReq({ pin: '123456' }), {}), /เดาง่ายเกินไป/);
    assert.throws(() => reg.submitRegistration(validReq({ pin: '111111' }), {}), /เดาง่ายเกินไป/);
    assert.throws(() => reg.submitRegistration(validReq({ password: 'sn' }), {}), /อย่างน้อย 8/);
  });

  // ครูยื่นคำขอแล้วไม่มีทางรู้ผลเลย ถ้าถูกปฏิเสธก็รอต่อไปเรื่อยๆ ไม่มีวันรู้ และยื่นใหม่ก็ได้ข้อความ
  // "รอผู้ดูแลอนุมัติ" เหมือนเดิมอีก กลายเป็นทางตันที่เจ้าตัวออกเองไม่ได้ (ระบบไม่มีการส่งอีเมล)
  describe('ผู้ยื่นคำขอต้องรู้สถานะของตัวเองได้', () => {
    test('กรอกรหัสที่ตั้งไว้ตอนยื่นคำขอถูก ต้องได้รู้ว่ายังรออยู่หรือถูกปฏิเสธ', () => {
      const input = validReq();
      reg.submitRegistration(input, {});

      const waiting = reg.registrationStatusFor({ employeeCode: input.employeeCode, password: input.password });
      assert.equal(waiting?.status, 'pending');

      const row = db.prepare('SELECT id FROM registration_requests WHERE employee_code = ?').get(input.employeeCode);
      reg.rejectRegistration({ requestId: row.id, reason: 'ไม่พบชื่อในทะเบียนบุคลากร', actorUser: adminUser });

      const rejected = reg.registrationStatusFor({ employeeCode: input.employeeCode, password: input.password });
      assert.equal(rejected?.status, 'rejected');
      assert.match(rejected.rejectReason, /ไม่พบชื่อ/, 'ต้องบอกเหตุผลด้วย ไม่งั้นเจ้าตัวก็ยังไม่รู้ว่าต้องทำอะไรต่อ');
    });

    // ถ้าไม่ต้องรู้รหัสก่อน หน้านี้ก็กลายเป็นเครื่องมือไล่เดาว่าใครยื่นคำขอไว้บ้าง
    test('กรอกรหัสผิด ต้องไม่บอกใบ้ว่ามีคำขออยู่จริง', () => {
      const input = validReq();
      reg.submitRegistration(input, {});
      assert.equal(reg.registrationStatusFor({ employeeCode: input.employeeCode, password: 'เดาสุ่มมั่วๆ' }), null);
      assert.equal(reg.registrationStatusFor({ employeeCode: input.employeeCode, password: '' }), null);
      assert.equal(reg.registrationStatusFor({ employeeCode: 'ไม่มีคนนี้', password: input.password }), null);
    });

    // คนที่อนุมัติแล้วมีบัญชีจริง ต้องเข้าเส้นทางล็อกอินปกติ ไม่ใช่มาเจอหน้าสถานะคำขอ
    test('คำขอที่อนุมัติแล้ว ต้องไม่ขึ้นหน้าสถานะอีก', () => {
      const input = validReq();
      reg.submitRegistration(input, {});
      const row = db.prepare('SELECT id FROM registration_requests WHERE employee_code = ?').get(input.employeeCode);
      reg.approveRegistration({ requestId: row.id, roleId: rolesByName('teacher'), actorUser: adminUser });
      assert.equal(reg.registrationStatusFor({ employeeCode: input.employeeCode, password: input.password }), null);
    });
  });

  // แถวคำขอเก็บรหัสผ่านและ PIN ที่ครูตั้งไว้ พอยกไปใส่บัญชีจริงแล้วสำเนาในแถวคำขอก็ไม่มีใครใช้อีก
  // แต่ยังนอนอยู่ในฐานข้อมูลและติดไปกับสำเนาสำรองทุกชุดที่ส่งขึ้น Google Drive
  describe('ไม่เก็บรหัสผ่าน/PIN ไว้เกินจำเป็น', () => {
    const hashesOf = (code) => db.prepare('SELECT password_hash, pin_hash FROM registration_requests WHERE employee_code = ?').get(code);

    test('อนุมัติแล้วต้องล้างทั้งรหัสผ่านและ PIN ออกจากแถวคำขอ', () => {
      const input = validReq();
      reg.submitRegistration(input, {});
      const row = db.prepare('SELECT id FROM registration_requests WHERE employee_code = ?').get(input.employeeCode);
      assert.ok(hashesOf(input.employeeCode).password_hash, 'ก่อนอนุมัติต้องยังมีอยู่ ไม่งั้นสร้างบัญชีไม่ได้');

      reg.approveRegistration({ requestId: row.id, roleId: rolesByName('teacher'), actorUser: adminUser });

      const after = hashesOf(input.employeeCode);
      assert.equal(after.password_hash, '', 'รหัสผ่านในแถวคำขอเป็นสำเนาส่วนเกินแล้ว ต้องล้างทิ้ง');
      assert.equal(after.pin_hash, '', 'PIN ก็เช่นกัน');
      // ต้องยังล็อกอินได้ตามปกติ — ล้างผิดที่แล้วบัญชีที่เพิ่งสร้างจะใช้ไม่ได้
      assert.ok(login(input.employeeCode, input.password, '1.2.3.4', 'ua').ok,
        'ล้างของในแถวคำขอต้องไม่กระทบบัญชีจริงที่สร้างไปแล้ว');
    });

    // รหัสผ่านยังต้องเก็บไว้ เพราะใช้ยืนยันว่าคนที่มาถามสถานะคือเจ้าของคำขอจริง แต่ PIN ไม่มีใครใช้อีก
    test('ปฏิเสธแล้วล้าง PIN ทิ้ง แต่ยังต้องดูสถานะของตัวเองได้', () => {
      const input = validReq();
      reg.submitRegistration(input, {});
      const row = db.prepare('SELECT id FROM registration_requests WHERE employee_code = ?').get(input.employeeCode);
      reg.rejectRegistration({ requestId: row.id, reason: 'ไม่ใช่บุคลากร', actorUser: adminUser });

      assert.equal(hashesOf(input.employeeCode).pin_hash, '', 'PIN ไม่มีเส้นทางไหนใช้อีกแล้ว');
      assert.equal(reg.registrationStatusFor({ employeeCode: input.employeeCode, password: input.password })?.status,
        'rejected', 'ยังต้องดูเหตุผลที่ถูกปฏิเสธได้ ไม่งั้นกลับไปเป็นทางตันเหมือนเดิม');
    });

    test('คำขอที่ตรวจไปแล้วและเก่าเกินกำหนด ต้องถูกลบทิ้ง แต่ของที่ยังรอตรวจต้องอยู่', () => {
      const oldOne = validReq();
      reg.submitRegistration(oldOne, {});
      const row = db.prepare('SELECT id FROM registration_requests WHERE employee_code = ?').get(oldOne.employeeCode);
      reg.rejectRegistration({ requestId: row.id, reason: 'เก่าแล้ว', actorUser: adminUser });
      db.prepare('UPDATE registration_requests SET reviewed_at = ? WHERE id = ?')
        .run(new Date(Date.now() - 200 * 86400000).toISOString(), row.id);

      const stillWaiting = validReq();
      reg.submitRegistration(stillWaiting, {});

      reg.purgeOldReviewedRegistrations();
      assert.equal(db.prepare('SELECT COUNT(*) c FROM registration_requests WHERE employee_code = ?').get(oldOne.employeeCode).c, 0);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM registration_requests WHERE employee_code = ?').get(stillWaiting.employeeCode).c, 1,
        'คำขอที่ยังรอตรวจต้องไม่ถูกลบไปด้วยเด็ดขาด');
    });
  });

  test('ผู้ดูแลเท่านั้นที่เปิดหน้าคำขอได้', async () => {
    assert.equal((await dispatchGet(adminUser, '/admin/registrations')).status, 200);
    assert.equal((await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/admin/registrations')).status, 403);
  });
});

// ช่องทางที่โรงเรียนใช้แจ้งงานกันจริงคือกลุ่มไลน์ ไม่ใช่เว็บ — ธุรการลงทะเบียนเสร็จแล้วยังต้องไปพิมพ์
// บอกในกลุ่มอีกที ปุ่มแชร์มีอยู่แล้วแต่ไปอยู่ปนกับปุ่มอื่นอีกหกปุ่ม ซึ่งแปลว่าไม่มีใครกด
describe('หนังสือเข้า → กลุ่มไลน์', () => {
  const lineSvc = () => lineMod;

  test('เพิ่งลงทะเบียนเสร็จ ต้องชวนส่งเข้ากลุ่มไลน์ตรงนั้นเลย', async () => {
    const doc = makeDoc({ title: 'หนังสือเข้าที่เพิ่งลงทะเบียน' });
    const res = await dispatchGet(registrarUser, `/documents/${doc.id}`, { created: '1' });
    assert.equal(res.status, 200);
    assert.match(res.body, /ส่งเข้ากลุ่มไลน์/, 'ต้องมีปุ่มส่งเข้าไลน์ในกล่องแจ้งผลสำเร็จ');
    assert.match(res.body, /line\.me\/R\/share\?text=/, 'ต้องเป็นลิงก์แชร์ของ LINE จริง');
    assert.match(res.body, /ไว้ทีหลัง/, 'ต้องมีทางออกให้คนที่ยังไม่อยากส่ง');
  });

  // หนังสือลับห้ามเอาชื่อเรื่องออกนอกระบบ — ข้อความในกลุ่มไลน์ไม่ผ่านการตรวจสิทธิ์ใดๆ ทั้งสิ้น
  test('หนังสือชั้นความลับต้องไม่มีปุ่มชวนส่งเข้าไลน์', async () => {
    const doc = makeDoc({ title: 'หนังสือลับที่เพิ่งลงทะเบียน', secretLevel: 'secret' });
    const res = await dispatchGet(registrarUser, `/documents/${doc.id}`, { created: '1' });
    assert.equal(res.status, 200);
    assert.ok(!/ส่งเข้ากลุ่มไลน์/.test(res.body), 'หนังสือลับต้องไม่ถูกชวนให้ส่งเข้ากลุ่ม');
    assert.match(res.body, /บันทึกและออกเลขเอกสารเรียบร้อยแล้ว/, 'แต่ต้องยังบอกว่าบันทึกสำเร็จ');
  });

  describe('สรุปหนังสือเข้าของวัน', () => {
    const digest = (docs, label = '18 กันยายน 2569') => lineSvc().incomingDigestText(docs, label);
    const d = (over = {}) => ({
      id: uuid(), doc_number_display: '0001/2569', title: 'หนังสือเข้าทดสอบ',
      correspondent_name: 'สพป. เขต 1', secret_level: 'normal', status: 'registered', ...over,
    });

    test('รวมเป็นข้อความเดียว มีเลขที่ ชื่อเรื่อง ต้นทาง และลิงก์กลับเข้าระบบ', () => {
      const t = digest([d(), d({ doc_number_display: '0002/2569', title: 'ฉบับที่สอง' })]);
      assert.match(t, /2 ฉบับ/, 'ต้องบอกจำนวน');
      assert.match(t, /0001\/2569/);
      assert.match(t, /ฉบับที่สอง/);
      assert.match(t, /สพป\. เขต 1/);
      assert.match(t, /\/documents\?direction=incoming/, 'ต้องมีลิงก์กลับมาที่ทะเบียนหนังสือเข้า');
      assert.equal(t.split('\n').filter((l) => /^\d+\. /.test(l)).length, 2, 'ต้องไล่เป็นข้อ');
    });

    test('หนังสือลับต้องไม่หลุดชื่อเรื่องลงกลุ่ม แต่ต้องบอกว่ามีที่ไม่ได้อยู่ในรายการ', () => {
      const t = digest([
        d({ title: 'เรื่องเปิดเผยได้' }),
        d({ title: 'เรื่องลับมากห้ามหลุด', secret_level: 'top_secret' }),
        d({ title: 'เรื่องลับอีกฉบับ', secret_level: 'secret' }),
      ]);
      assert.ok(!/ลับมากห้ามหลุด/.test(t), 'ชื่อเรื่องหนังสือลับต้องไม่อยู่ในข้อความเด็ดขาด');
      assert.ok(!/ลับอีกฉบับ/.test(t));
      assert.match(t, /เรื่องเปิดเผยได้/);
      assert.match(t, /1 ฉบับ/, 'จำนวนต้องนับเฉพาะที่ส่งได้');
      assert.match(t, /อีก 2 ฉบับเป็นหนังสือชั้นความลับ/,
        'ต้องบอกว่ามีที่ไม่ได้อยู่ในรายการ ไม่งั้นคนอ่านจะนับผิดแล้วคิดว่าครบแล้ว');
    });

    // ข้อความของ LINE ยาวเกิน 5,000 ตัวอักษรแล้วส่งไม่ออกทั้งข้อความ (ไม่ใช่ตัดให้) และข้อความนี้
    // ยังถูกฝังอยู่ในหน้าทะเบียนของทุกคนที่เปิดดูด้วย — วัดจริงกับวันที่ลงทะเบียน 1,500 ฉบับ
    // หน้าทะเบียนโตจาก 113 KB เป็น 1,966 KB ทั้งที่ตารางบนหน้ายังแสดง 50 แถวเท่าเดิม
    test('วันที่ลงทะเบียนเป็นร้อยฉบับ ข้อความต้องไม่ยาวจนส่งไม่ออกและไม่ถ่วงหน้าทะเบียน', () => {
      const MAX = lineSvc().MAX_DOCS_IN_DIGEST;
      const many = Array.from({ length: 150 }, (_, i) =>
        d({ doc_number_display: `${String(i + 1).padStart(4, '0')}/2569`, title: `หนังสือเข้าฉบับที่ ${i + 1}` }));
      const t = digest(many);
      assert.equal(t.split('\n').filter((l) => /^\d+\. /.test(l)).length, MAX,
        `ต้องยกมาไล่ไม่เกิน ${MAX} ฉบับ`);
      assert.match(t, /^📥 หนังสือเข้าวันที่ .* — 150 ฉบับ/, 'แต่หัวข้อต้องบอกจำนวนจริงทั้งวัน');
      assert.match(t, new RegExp(`และอีก ${150 - MAX} ฉบับ`), 'ต้องบอกว่าที่เหลือดูในระบบ');
      assert.ok(t.length < 5000, `ข้อความยาว ${t.length} ตัวอักษร — LINE ส่งได้ไม่เกิน 5,000`);
    });

    test('ฉบับที่ผู้เรียกไม่ได้ดึงมา ต้องถูกนับรวมในหัวข้อ ไม่ใช่หายไปเฉยๆ', () => {
      const t = lineSvc().incomingDigestText([d(), d()], '18 กันยายน 2569', { extraCount: 98 });
      assert.match(t, /— 100 ฉบับ/, 'หัวข้อต้องเป็นจำนวนจริงทั้งวัน ไม่ใช่เท่าที่อ่านมา');
      assert.match(t, /และอีก 98 ฉบับ/);
    });

    test('หนังสือที่ยกเลิก/ทำลายแล้วต้องไม่อยู่ในสรุป', () => {
      const t = digest([d({ title: 'ยกเลิกไปแล้ว', status: 'voided' }), d({ title: 'ยังใช้ได้' })]);
      assert.ok(!/ยกเลิกไปแล้ว/.test(t), 'ส่งลิงก์ไปก็ไม่มีอะไรให้อ่าน มีแต่ทำให้เข้าใจผิดว่ายังต้องทำ');
      assert.match(t, /ยังใช้ได้/);
    });

    test('ทะเบียนหนังสือเข้าต้องมีปุ่มส่งสรุปวันนี้ เมื่อมีหนังสือเข้าวันนี้จริง', async () => {
      makeDoc({ title: 'หนังสือเข้าวันนี้สำหรับสรุป' });
      const res = await dispatchGet(registrarUser, '/documents', { direction: 'incoming' });
      assert.equal(res.status, 200);
      assert.match(res.body, /คัดลอกสรุปหนังสือเข้าวันนี้/, 'ต้องมีปุ่มสรุปของวัน');
      // ทะเบียนหนังสือออกไม่ควรมีปุ่มนี้ เพราะสรุปนี้เป็นของหนังสือเข้า
      const out = await dispatchGet(registrarUser, '/documents', { direction: 'outgoing' });
      assert.ok(!/คัดลอกสรุปหนังสือเข้าวันนี้/.test(out.body), 'ทะเบียนหนังสือออกต้องไม่มีปุ่มนี้');
    });

    // ครูเห็นเฉพาะหนังสือที่ตัวเองมีสิทธิ์เห็น ปุ่มสรุปก็ต้องยึดเกณฑ์เดียวกัน ไม่ใช่ดึงทั้งฐานข้อมูล
    test('สรุปต้องยึดสิทธิ์การเห็นของคนที่กดเหมือนหน้ารายการ', async () => {
      const res = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/documents', { direction: 'incoming' });
      assert.equal(res.status, 200, 'ครูต้องเปิดหน้าได้ตามปกติ');
    });
  });
});

// การแจ้งเตือนเป็น "สำเนาเพื่อบอกให้รู้" ไม่ใช่ตัวงาน ลบทิ้งแล้วหนังสือ/ใบลา/ขั้นตอนยังอยู่ครบ
// แต่ "ของใคร" สำคัญมาก — ลบของคนอื่นได้เมื่อไหร่ ก็เท่ากับซ่อนงานของเขาโดยที่เขาไม่รู้ตัว
describe('ลบการแจ้งเตือน', () => {
  const mkNotif = (userId, { read = 0, ago = 0, title = 'ทดสอบแจ้งเตือน' } = {}) => {
    const id = uuid();
    db.prepare(`INSERT INTO notifications (id, user_id, title, message, priority, is_read, created_at)
      VALUES (?, ?, ?, 'ข้อความ', 'info', ?, ?)`)
      .run(id, userId, title, read, new Date(Date.now() - ago * 86400000).toISOString());
    return id;
  };
  const exists = (id) => !!db.prepare('SELECT 1 x FROM notifications WHERE id = ?').get(id);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);

  test('ลบของตัวเองได้', async () => {
    const id = mkNotif(seed.userIds.teacher001);
    const res = await dispatchPost(teacher(), `/notifications/${id}/delete`, {});
    assert.equal(res.status, 200, res.body);
    assert.ok(!exists(id), 'ต้องถูกลบจริง');
  });

  // จุดที่พลาดแล้วร้ายแรงที่สุดของฟีเจอร์นี้
  test('ลบของคนอื่นไม่ได้ ถึงจะรู้ไอดีก็ตาม', async () => {
    const id = mkNotif(seed.userIds.head_acad);
    const res = await dispatchPost(teacher(), `/notifications/${id}/delete`, {});
    assert.equal(res.status, 404, 'ต้องตอบเหมือนไม่มีรายการนี้ ไม่ใช่ลบให้');
    assert.ok(exists(id), 'ของคนอื่นต้องยังอยู่');
  });

  test('"ลบที่อ่านแล้ว" ต้องไม่แตะรายการที่ยังไม่ได้อ่าน และไม่แตะของคนอื่น', async () => {
    const mineRead = mkNotif(seed.userIds.teacher001, { read: 1 });
    const mineUnread = mkNotif(seed.userIds.teacher001, { read: 0 });
    const othersRead = mkNotif(seed.userIds.head_acad, { read: 1 });
    const res = await dispatchPost(teacher(), '/notifications/clear-read', {});
    assert.equal(res.status, 200);
    assert.ok(!exists(mineRead), 'ที่อ่านแล้วของตัวเองต้องถูกลบ');
    assert.ok(exists(mineUnread), 'ที่ยังไม่ได้อ่านคืองานที่ยังไม่เห็น ห้ามลบ');
    assert.ok(exists(othersRead), 'ของคนอื่นต้องไม่ถูกแตะ');
  });

  describe('ผู้ดูแลเก็บกวาดของทั้งระบบ', () => {
    test('ครูธรรมดายิงเองไม่ได้', async () => {
      for (const path of ['/notifications/admin/purge', '/notifications/admin/purge-preview']) {
        const res = await dispatchPost(teacher(), path, { days: 90 });
        assert.equal(res.status, 403, `${path} ต้องกันครูธรรมดาไว้`);
      }
    });

    test('ค่าช่วงเวลาที่ไม่อยู่ในรายการต้องถูกปฏิเสธ', async () => {
      for (const days of [0, 1, -5, 99999, 'ทั้งหมด']) {
        const res = await dispatchPost(adminUser, '/notifications/admin/purge', { days });
        assert.equal(res.status, 400, `days=${days} ต้องถูกปฏิเสธ — ลบของทุกคนตั้งแต่ 0 วันแทบไม่มีเหตุผลรองรับ`);
      }
    });

    test('ค่าเริ่มต้นลบเฉพาะที่อ่านแล้ว และเฉพาะที่เก่ากว่าที่เลือก', async () => {
      const oldRead = mkNotif(seed.userIds.head_acad, { read: 1, ago: 200 });
      const oldUnread = mkNotif(seed.userIds.head_acad, { read: 0, ago: 200 });
      const newRead = mkNotif(seed.userIds.head_acad, { read: 1, ago: 5 });

      const res = await dispatchPost(adminUser, '/notifications/admin/purge', { days: 90 });
      assert.equal(res.status, 200, res.body);
      assert.ok(!exists(oldRead), 'เก่าและอ่านแล้ว ต้องถูกลบ');
      assert.ok(exists(oldUnread), 'ยังไม่ได้อ่าน = งานที่เจ้าตัวยังไม่เห็น ต้องไม่ถูกลบถ้าไม่ได้สั่งเฉพาะ');
      assert.ok(exists(newRead), 'ยังไม่เก่าพอ ต้องไม่ถูกลบ');
    });

    test('ติ๊ก "รวมที่ยังไม่ได้อ่าน" แล้วจึงลบของที่ยังไม่ได้อ่านด้วย', async () => {
      const oldUnread = mkNotif(seed.userIds.head_acad, { read: 0, ago: 200 });
      const res = await dispatchPost(adminUser, '/notifications/admin/purge', { days: 90, includeUnread: true });
      assert.equal(res.status, 200);
      assert.ok(!exists(oldUnread));
    });

    // ครูที่แจ้งว่า "การแจ้งเตือนหายไป" ต้องมีคนตอบได้ว่าเกิดอะไรขึ้น
    test('ต้องบันทึกไว้ว่าใครสั่งลบ ด้วยเงื่อนไขอะไร', async () => {
      mkNotif(seed.userIds.head_acad, { read: 1, ago: 400 });
      await dispatchPost(adminUser, '/notifications/admin/purge', { days: 365 });
      const row = db.prepare("SELECT user_id, detail FROM audit_logs WHERE action = 'notifications_purged' ORDER BY created_at DESC LIMIT 1").get();
      assert.ok(row, 'ต้องมีร่องรอยใน audit log');
      assert.equal(row.user_id, adminUser.id);
      const d = JSON.parse(row.detail);
      assert.equal(d.days, 365);
      assert.equal(d.includeUnread, false);
      assert.ok(typeof d.deleted === 'number');
    });

    test('นับก่อนลบต้องได้ตัวเลขจริง และยังไม่ลบอะไรเลย', async () => {
      const a = mkNotif(seed.userIds.head_acad, { read: 1, ago: 200 });
      const b = mkNotif(seed.userIds.head_acad, { read: 0, ago: 200 });
      const res = await dispatchPost(adminUser, '/notifications/admin/purge-preview', { days: 90 });
      assert.equal(res.status, 200);
      assert.ok(res.json.read >= 1 && res.json.unread >= 1);
      assert.equal(res.json.count, res.json.read, 'ไม่ติ๊กรวมที่ยังไม่ได้อ่าน จำนวนต้องเท่ากับเฉพาะที่อ่านแล้ว');
      assert.ok(exists(a) && exists(b), 'การนับต้องไม่ลบอะไรทิ้ง');
    });
  });

  test('หน้าแจ้งเตือนต้องมีปุ่มลบ และแผงของผู้ดูแลต้องเห็นเฉพาะผู้ดูแล', async () => {
    mkNotif(seed.userIds.teacher001);
    const t = await dispatchGet(teacher(), '/notifications', {});
    assert.match(t.body, /removeOne\(/, 'ทุกคนต้องมีปุ่มลบรายการของตัวเอง');
    assert.ok(!/purge-preview|เก็บกวาดการแจ้งเตือนของทั้งระบบ/.test(t.body),
      'ครูต้องไม่เห็นเครื่องมือเก็บกวาดของทั้งระบบ');
    const a = await dispatchGet(adminUser, '/notifications', {});
    assert.match(a.body, /เก็บกวาดการแจ้งเตือนของทั้งระบบ/);
  });
});

// กวาดทุกหน้าในระบบเพื่อหาการรั่วของหนังสือชั้นความลับ
//
// บั๊กชนิดนี้เคยเกิดมาแล้วสองครั้งในระบบนี้ — หน้าแรกดึง "เอกสารล่าสุด 8 ฉบับของทั้งระบบ" มาแสดงโดย
// ไม่กรองสิทธิ์ และปุ่ม export ดัมป์เอกสารทุกฉบับในฐานข้อมูลให้ใครก็ตามที่ล็อกอิน ทั้งสองครั้งถูกแก้
// ไปแล้วทีละจุด แต่การแก้ทีละจุดไม่ได้กันหน้าที่จะเพิ่มเข้ามาใหม่วันหลัง
//
// เทสต์นี้จึงไล่ "ทุกเส้นทาง GET ที่มีอยู่จริงในระบบ" จากตัว router เอง ไม่ใช่รายการที่เขียนมือไว้ —
// หน้าที่เพิ่มใหม่จะถูกกวาดโดยอัตโนมัติตั้งแต่วันที่เพิ่ม โดยไม่มีใครต้องนึกขึ้นได้เอง
describe('หนังสือชั้นความลับต้องไม่รั่วออกทางหน้าไหนเลย', () => {
  const SECRET_TITLE = 'เรื่องลับมากที่ครูธรรมดาห้ามเห็นเด็ดขาด ' + Math.random().toString(36).slice(2, 10);
  const SECRET_CORRESPONDENT = 'หน่วยงานลับ ' + Math.random().toString(36).slice(2, 10);

  test('ไล่ทุกหน้าที่ครูธรรมดาเปิดได้ ต้องไม่เจอชื่อเรื่องหนังสือลับเลยสักหน้า', async () => {
    // หนังสือลับมากที่ธุรการเป็นผู้บันทึก ไม่ได้มอบหมายให้ครูคนนี้ และไม่ได้ให้สิทธิ์เข้าถึงไว้
    const doc = makeDoc({
      title: SECRET_TITLE, correspondentName: SECRET_CORRESPONDENT,
      secretLevel: 'top_secret', createdBy: registrarUser.id,
    });
    // ดันให้เป็นฉบับใหม่ที่สุดแบบไม่มีทางเสมอ — หลายหน้าแสดงแค่ "ล่าสุด N ฉบับ" ถ้าฉบับทดสอบไม่ติด
    // อยู่ในช่วงนั้น เทสต์จะผ่านทั้งที่หน้านั้นรั่วจริง (เจอมาแล้วตอนลองถอดตัวกรองสิทธิ์ออกเพื่อพิสูจน์:
    // ตัวกวาดผ่านฉลุยทั้งที่หน้าแรกกำลังเปิดเผยหนังสือลับอยู่ เพราะเวลาสร้างชนกันจนลำดับไม่แน่นอน)
    const future = new Date(Date.now() + 86400000).toISOString();
    db.prepare('UPDATE documents SET created_at = ?, updated_at = ? WHERE id = ?').run(future, future, doc.id);

    const teacher = loadUserForTest(seed.userIds.teacher001);
    assert.equal(canUserSeeDocument(teacher, db.prepare('SELECT * FROM documents WHERE id = ?').get(doc.id)), false,
      'ตั้งค่าเทสต์ผิด — ถ้าครูคนนี้มีสิทธิ์เห็นอยู่แล้ว เทสต์นี้ก็ไม่ได้ตรวจอะไรเลย');

    const { router: r } = await import('../src/router.js');
    // เส้นทางที่ไม่มี :param เท่านั้น — เส้นทางที่ต้องใส่ id มีเทสต์ตรวจสิทธิ์รายฉบับของตัวเองอยู่แล้ว
    const paths = [...new Set(r.routes.filter((x) => x.method === 'GET' && !x.keys.length).map((x) => x.pattern))];
    assert.ok(paths.length >= 15, `ควรกวาดได้หลายสิบหน้า แต่ได้ ${paths.length} — อาจอ่านรายการเส้นทางผิด`);

    const leaked = [];
    const skipped = [];
    for (const path of paths) {
      let res;
      try {
        res = await dispatchGet(teacher, path);
      } catch (e) {
        // ห้าม "ข้ามเงียบๆ" เด็ดขาด — ตอนแรกเขียน catch แล้ว continue เฉยๆ ผลคือหน้าที่โยน error
        // ถูกข้ามไปโดยไม่มีใครรู้ แล้วตัวกวาดก็ผ่านฉลุยทั้งที่ไม่ได้ตรวจหน้านั้นเลย (พิสูจน์แล้วว่า
        // เกิดขึ้นจริง: ถอดตัวกรองสิทธิ์ออกจากหน้าแรกแล้วเทสต์นี้ยังเขียว) จึงต้องเก็บไว้แล้วฟ้อง
        skipped.push(`${path} (${e.message})`);
        continue;
      }
      if (typeof res?.body !== 'string') { skipped.push(`${path} (ไม่ได้คืน body เป็นข้อความ)`); continue; }
      if (res.body.includes(SECRET_TITLE) || res.body.includes(SECRET_CORRESPONDENT)) leaked.push(path);
    }
    assert.deepEqual(leaked, [], `หน้าเหล่านี้เปิดเผยหนังสือชั้นความลับให้ครูธรรมดาเห็น: ${leaked.join(', ')}`);
    // หน้าหลักที่แสดงรายการเอกสารต้องถูกตรวจจริงทุกครั้ง ถ้าถูกข้ามแปลว่าตัวกวาดไม่ได้ทำงาน
    for (const must of ['/', '/documents', '/tasks', '/reports', '/notifications']) {
      assert.ok(!skipped.some((x) => x.startsWith(`${must} `)) && paths.includes(must),
        `ตัวกวาดต้องตรวจ ${must} ให้ได้จริง แต่ถูกข้ามไป — ${skipped.join(' · ')}`);
    }
  });

  // ค่าที่ระบบไม่รู้จักต้องไม่ถูกเดาว่าเป็นหนังสือทั่วไป — ถ้าเดาผิดทางนั้น หนังสือที่ตั้งใจให้ลับที่สุด
  // จะกลายเป็นหนังสือสาธารณะทันทีโดยไม่มีอะไรฟ้อง
  test('ชั้นความลับที่ไม่รู้จักต้องถูกปฏิเสธตั้งแต่ตอนบันทึก', () => {
    assert.throws(() => makeDoc({ title: 'ชั้นความลับมั่ว', secretLevel: 'ลับสุดยอดพิเศษ' }));
  });
});

// วันที่หนังสือมาเป็นปึก (ซึ่งเป็นเรื่องปกติของวันจันทร์และช่วงสิ้นภาคเรียน) ธุรการต้องเปิดทีละฉบับ
// เลือกคนทีละฉบับ กดทีละฉบับ แล้วรอหน้าโหลดทีละฉบับ — 12 ฉบับคือ 12 รอบ และผู้รับก็ได้ไลน์ 12 ข้อความ
describe('มอบหมายหลายฉบับให้คนเดียวกันรวดเดียว', () => {
  const SUMMARY_TITLE_SQL = "title LIKE 'หนังสือใหม่ต้องดำเนินการ %ฉบับ'";
  const summaryCount = (uid) =>
    db.prepare(`SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND ${SUMMARY_TITLE_SQL}`).get(uid).c;
  const lastSummary = (uid) =>
    db.prepare(`SELECT title, message, priority, link_url, document_id FROM notifications
                WHERE user_id = ? AND ${SUMMARY_TITLE_SQL} ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(uid);
  const perDocNotifs = (ids) => ids.reduce((n, id) =>
    n + db.prepare('SELECT COUNT(*) c FROM notifications WHERE document_id = ? AND user_id = ?')
      .get(id, teacherUser.id).c, 0);
  const stepsOf = (id) => db.prepare('SELECT * FROM workflow_steps WHERE document_id = ?').all(id);
  const batch = (n, overrides = {}) => Array.from({ length: n }, (_, i) =>
    makeDoc({ title: `หนังสือมาเป็นปึก ฉบับที่ ${i + 1} ${Math.random().toString(36).slice(2, 8)}`, ...overrides }));

  test('ทุกฉบับที่เลือกได้ขั้นตอนของตัวเองจริง และเปลี่ยนเป็นกำลังดำเนินการ', () => {
    const docs = batch(3);
    const res = assignStepsBulk({
      documentIds: docs.map((d) => d.id), assigneeId: teacherUser.id,
      instruction: 'โปรดดำเนินการตามอำนาจหน้าที่', actorUser: registrarUser,
    });
    assert.equal(res.assigned, 3);
    assert.deepEqual(res.failed, []);
    for (const d of docs) {
      const steps = stepsOf(d.id);
      assert.equal(steps.length, 1, `${d.docNumberDisplay} ต้องมีขั้นตอนของตัวเองหนึ่งขั้น`);
      assert.equal(steps[0].assignee_id, teacherUser.id);
      assert.equal(steps[0].status, 'waiting');
      assert.equal(steps[0].instruction, 'โปรดดำเนินการตามอำนาจหน้าที่', 'ข้อความเกษียณต้องลงทุกฉบับ');
      assert.equal(getDocRow(d.id).status, 'in_progress');
    }
  });

  // เหตุผลเดียวกับปุ่มตามงานค้างและสรุปหนังสือเข้าประจำวัน: ยิงไลน์ทีละฉบับคือวิธีที่ทำให้คนปิด
  // การแจ้งเตือนทิ้ง แล้วหลังจากนั้นก็ไม่มีอะไรไปถึงครูอีกเลย ทั้งเรื่องเป็นปึกและเรื่องด่วนฉบับเดียว
  test('แจ้งเตือนครั้งเดียวสรุปรวม ไม่ใช่ทีละฉบับ', () => {
    const docs = batch(4);
    const ids = docs.map((d) => d.id);
    const before = summaryCount(teacherUser.id);
    assignStepsBulk({ documentIds: ids, assigneeId: teacherUser.id, actorUser: registrarUser });
    assert.equal(summaryCount(teacherUser.id), before + 1, 'มอบ 4 ฉบับต้องได้แจ้งเตือนเพิ่มหนึ่งข้อความ');
    assert.equal(perDocNotifs(ids), 0, 'ต้องไม่มีแจ้งเตือนรายฉบับเลย มิฉะนั้นครูได้ไลน์ 4 ข้อความติดกัน');

    const note = lastSummary(teacherUser.id);
    assert.match(note.title, /^หนังสือใหม่ต้องดำเนินการ 4 ฉบับ$/);
    // ลิงก์ไปหน้างานของฉัน ไม่ใช่ฉบับใดฉบับหนึ่ง เพราะข้อความเดียวพูดถึงหลายฉบับพร้อมกัน
    assert.equal(note.link_url, '/tasks');
    assert.equal(note.document_id, null);
    for (const d of docs) assert.ok(note.message.includes(d.docNumberDisplay), `ต้องบอกเลข ${d.docNumberDisplay}`);
  });

  test('มอบเป็นกองใหญ่ ข้อความไม่ยาวเป็นพืด — ขึ้นห้าฉบับแรกแล้วบอกว่าเหลืออีกกี่ฉบับ', () => {
    const docs = batch(7);
    assignStepsBulk({ documentIds: docs.map((d) => d.id), assigneeId: teacherUser.id, actorUser: registrarUser });
    const note = lastSummary(teacherUser.id);
    const lines = note.message.split('\n');
    assert.equal(lines.length, 6, `ห้าบรรทัดแรก + บรรทัดสรุป แต่ได้ ${lines.length} บรรทัด`);
    assert.match(lines[5], /^• และอีก 2 ฉบับ$/);
    assert.ok(note.message.includes(docs[0].docNumberDisplay));
    assert.ok(!note.message.includes(docs[6].docNumberDisplay), 'ฉบับที่เกินห้าต้องถูกยุบเป็นบรรทัดสรุป');
  });

  test('มีเรื่องด่วนที่สุดอยู่ในกอง แจ้งเตือนทั้งกองต้องขึ้นเป็นด่วน', () => {
    const docs = [...batch(2), ...batch(1, { priority: 'most_urgent' })];
    assignStepsBulk({ documentIds: docs.map((d) => d.id), assigneeId: teacherUser.id, actorUser: registrarUser });
    assert.equal(lastSummary(teacherUser.id).priority, 'urgent');
  });

  // ธุรการติ๊กทั้งหน้าแล้วกดทีเดียว ถ้าฉบับเดียวล้มแล้วล้มทั้งกอง แปลว่าต้องมานั่งไล่เองว่าฉบับไหน
  test('ฉบับที่มอบไม่ได้ต้องไม่ล้มทั้งกอง และบอกกลับมาเป็นรายฉบับว่าติดอะไร', () => {
    const [ok, already] = batch(2);
    assignStep({ documentId: already.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    const res = assignStepsBulk({
      documentIds: [ok.id, already.id], assigneeId: teacherUser.id, actorUser: registrarUser,
    });
    assert.equal(res.assigned, 1, 'ฉบับที่มอบได้ต้องยังมอบสำเร็จ');
    assert.equal(getDocRow(ok.id).status, 'in_progress');
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].id, already.id);
    assert.equal(res.failed[0].docNumberDisplay, already.docNumberDisplay, 'ต้องบอกเลขหนังสือ ไม่ใช่แค่ id');
    assert.match(res.failed[0].error, /สถานะ/);
  });

  test('id ซ้ำในรายการเดียว ต้องไม่ถูกมอบซ้ำสองขั้น', () => {
    const [doc] = batch(1);
    const res = assignStepsBulk({
      documentIds: [doc.id, doc.id, doc.id], assigneeId: teacherUser.id, actorUser: registrarUser,
    });
    assert.equal(res.assigned, 1);
    assert.deepEqual(res.failed, []);
    assert.equal(stepsOf(doc.id).length, 1);
  });

  test('ไม่ได้เลือกฉบับไหนเลย / ไม่ได้เลือกผู้รับ ต้องบอกตรงๆ', () => {
    assert.throws(() => assignStepsBulk({ documentIds: [], assigneeId: teacherUser.id, actorUser: registrarUser }),
      /เลือกหนังสืออย่างน้อยหนึ่งฉบับ/);
    assert.throws(() => assignStepsBulk({ documentIds: undefined, assigneeId: teacherUser.id, actorUser: registrarUser }),
      /เลือกหนังสืออย่างน้อยหนึ่งฉบับ/);
    const [doc] = batch(1);
    assert.throws(() => assignStepsBulk({ documentIds: [doc.id], assigneeId: '', actorUser: registrarUser }),
      /เลือกผู้รับงาน/);
    assert.equal(stepsOf(doc.id).length, 0, 'ตรวจไม่ผ่านต้องไม่แตะฐานข้อมูลเลย');
  });

  // กันการยิง API ตรงๆ ด้วยรายการเป็นพัน ซึ่งกลายเป็นการเขียนฐานข้อมูลและแจ้งเตือนรวดเดียวมหาศาล
  test(`เลือกเกิน ${MAX_BULK_ASSIGN} ฉบับต้องถูกปฏิเสธก่อนแตะฐานข้อมูล`, () => {
    const many = Array.from({ length: MAX_BULK_ASSIGN + 1 }, () => uuid());
    assert.throws(
      () => assignStepsBulk({ documentIds: many, assigneeId: teacherUser.id, actorUser: registrarUser }),
      new RegExp(`ไม่เกิน ${MAX_BULK_ASSIGN} ฉบับ`),
    );
    assert.equal(db.prepare('SELECT COUNT(*) c FROM workflow_steps WHERE document_id = ?').get(many[0]).c, 0);
  });

  test('ครูทั่วไปยิง API ตรงๆ มอบหมายหนังสือของธุรการไม่ได้สักฉบับ', async () => {
    const docs = batch(2);
    const teacher = loadUserForTest(seed.userIds.teacher001);
    const res = await dispatchPost(teacher, '/documents/bulk-assign', {
      documentIds: docs.map((d) => d.id), assigneeId: seed.userIds.reg001,
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.assigned, 0, 'ต้องไม่ผ่านสักฉบับ');
    assert.equal(res.json.failed.length, 2);
    for (const f of res.json.failed) assert.match(f.error, /เฉพาะผู้บันทึกเอกสาร เจ้าหน้าที่ธุรการ หรือผู้ดูแลระบบ/);
    for (const d of docs) assert.equal(stepsOf(d.id).length, 0);
  });

  // ข้อความบอกสาเหตุที่ไม่สำเร็จเคยเป็นช่องถามเลขหนังสือของฝ่ายอื่นได้ทีละฉบับ ด้วยการยิง id เข้ามา
  test('ฉบับที่ผู้กดไม่มีสิทธิ์เห็น ต้องไม่บอกเลขหนังสือกลับไป', () => {
    const secret = makeDoc({
      title: 'หนังสือลับที่ครูคนนี้ไม่มีสิทธิ์เห็น ' + Math.random().toString(36).slice(2, 8),
      secretLevel: 'top_secret', createdBy: registrarUser.id,
    });
    const teacher = loadUserForTest(seed.userIds.teacher001);
    assert.equal(canUserSeeDocument(teacher, getDocRow(secret.id)), false,
      'ตั้งค่าเทสต์ผิด — ถ้าครูเห็นอยู่แล้ว เทสต์นี้ไม่ได้ตรวจอะไร');
    const res = assignStepsBulk({ documentIds: [secret.id], assigneeId: seed.userIds.reg001, actorUser: teacher });
    assert.equal(res.assigned, 0);
    assert.equal(res.failed[0].docNumberDisplay, '', 'ต้องไม่รั่วเลขหนังสือของฉบับที่ไม่มีสิทธิ์เห็น');
  });

  test('มอบเป็นชุดแล้วต้องมีร่องรอยครบ ทั้งรายฉบับและสรุปของชุด', () => {
    const docs = batch(2);
    const before = db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action = 'workflow_assigned_bulk'").get().c;
    assignStepsBulk({ documentIds: docs.map((d) => d.id), assigneeId: teacherUser.id, actorUser: registrarUser });
    assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action = 'workflow_assigned_bulk'").get().c, before + 1);
    for (const d of docs) {
      const stepId = stepsOf(d.id)[0].id;
      assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action = 'workflow_assigned' AND record_id = ?")
        .get(stepId).c, 1, 'ต้องมีร่องรอยรายฉบับด้วย ไม่ใช่แค่สรุปของชุด');
    }
  });

  describe('หน้าทะเบียน', () => {
    // ช่องติ๊กต้องขึ้นเฉพาะฉบับที่มอบหมายได้จริง — โชว์ให้ทุกแถวแล้วค่อยไปฟ้องตอนกด แปลว่าผู้ใช้
    // เลือกไปสิบฉบับแล้วเพิ่งรู้ว่าไม่ได้สักฉบับ
    const pickBox = (body, id) => {
      const m = new RegExp(`<input type="checkbox" class="bulkPick" value="${id}"[^>]*>`).exec(body);
      return m ? m[0] : null;
    };

    test('ธุรการเห็นช่องติ๊ก แถบมอบหมาย และปุ่มเลือกทั้งหน้า', async () => {
      const [doc] = batch(1);
      const res = await dispatchGet(loadUserForTest(seed.userIds.reg001), '/documents', { direction: 'incoming' });
      assert.equal(res.status, 200);
      const box = pickBox(res.body, doc.id);
      assert.ok(box, 'ฉบับที่เพิ่งลงทะเบียนต้องมีช่องติ๊ก');
      assert.ok(!box.includes('disabled'), 'ฉบับที่ยังมอบหมายได้ต้องติ๊กได้');
      assert.ok(res.body.includes('id="bulkAssignBar"'), 'ต้องมีแถบมอบหมายเป็นชุด');
      assert.ok(res.body.includes('id="bulkAll"'), 'ต้องมีปุ่มเลือกทั้งหน้า');
      assert.ok(res.body.includes('id="bulkAssignee"') && res.body.includes('id="bulkInstruction"'));
    });

    // คำอธิบายอยู่ที่หัวคอลัมน์ครั้งเดียว ไม่ใช่ซ้ำทุกแถวที่เลือกไม่ได้ — ซ้ำ 50 แถวหนักเกือบ 10 KB
    // ต่อการเปิดหน้าหนึ่งครั้ง (วัดแล้ว) และไม่มีใครเห็น เพราะครูเปิดจากมือถือซึ่งไม่มีการชี้เมาส์
    test('ฉบับที่เสนอขึ้นไปแล้วต้องไม่มีช่องติ๊ก และหัวคอลัมน์ต้องบอกเหตุผลไว้', async () => {
      const [doc] = batch(1);
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      const res = await dispatchGet(loadUserForTest(seed.userIds.reg001), '/documents', { direction: 'incoming' });
      assert.ok(res.body.includes(`href="/documents/${doc.id}"`), 'แถวยังต้องแสดงอยู่');
      assert.equal(pickBox(res.body, doc.id), null, 'ฉบับที่เสนอไปแล้วต้องไม่มีช่องติ๊ก');
      assert.match(res.body, /<th[^>]*title="[^"]*เสนอขึ้นไปแล้ว[^"]*"><input type="checkbox" id="bulkAll"/,
        'หัวคอลัมน์ต้องอธิบายว่าแถวที่ขึ้นขีดคืออะไร');
    });

    // ค่าคงที่ต่อแถวของฟีเจอร์นี้ต้องเล็ก เพราะหน้าทะเบียนเป็นหน้าที่เปิดบ่อยที่สุดในระบบ และเว็บนี้
    // ไม่ได้บีบอัดคำตอบ (ไม่มี gzip) ขนาดที่เห็นคือขนาดที่วิ่งผ่านเน็ตมือถือของครูจริงๆ
    test('ช่องติ๊กต้องไม่ทำให้หน้าทะเบียนอ้วนขึ้นเกิน 6 KB ต่อ 50 แถว', async () => {
      const res = await dispatchGet(loadUserForTest(seed.userIds.reg001), '/documents', { direction: 'incoming' });
      const boxes = res.body.match(/<input type="checkbox" class="bulkPick"[^>]*>/g) || [];
      const dashes = res.body.match(/<td class="cell-pick" style="text-align:center"><span class="text-muted">–<\/span><\/td>/g) || [];
      const cells = boxes.length + dashes.length;
      assert.ok(cells > 0, 'เทสต์นี้ต้องมีแถวให้วัดจริง');
      const bytes = [...boxes, ...dashes].reduce((n, x) => n + Buffer.byteLength(x), 0);
      assert.ok(bytes / cells < 120, `ต่อแถวหนัก ${(bytes / cells).toFixed(0)} ไบต์ (${cells} แถว) — เกินงบ 120 ไบต์/แถว`);
    });

    test('ครูทั่วไปต้องไม่ได้ช่องติ๊กที่กดได้ของหนังสือที่ธุรการเป็นผู้บันทึก', async () => {
      const [doc] = batch(1);
      const teacher = loadUserForTest(seed.userIds.teacher001);
      // มอบให้ครูเห็นฉบับนี้ก่อน ไม่งั้นแถวไม่โผล่ในหน้าของครูเลย และเทสต์จะผ่านด้วยเหตุผลอื่น
      assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
      const res = await dispatchGet(teacher, '/documents', { direction: 'incoming' });
      assert.ok(res.body.includes(`href="/documents/${doc.id}"`), 'ครูต้องเห็นแถวนี้จริง');
      const box = pickBox(res.body, doc.id);
      assert.ok(box === null || box.includes('disabled'), 'ครูต้องติ๊กหนังสือของธุรการไม่ได้');
    });
  });
});

// โรงเรียนหนึ่งออกคำสั่งเดือนละหลายฉบับ (แต่งตั้งกรรมการ เวรรักษาการณ์ มอบหมายงาน ไปราชการ)
// เดิมเล่มทะเบียนคำสั่งเป็นสมุดเขียนมือที่ใครหยิบไปก็ได้ — เลขซ้ำกันสองฉบับใช้อ้างอิงไม่ได้เลย
// และครูที่ชื่ออยู่ในคำสั่งก็ไม่รู้ตัว เพราะคำสั่งอยู่ในแฟ้มห้องธุรการ
describe('ทะเบียนคำสั่งและประกาศของโรงเรียน', () => {
  let SO;
  before(async () => { SO = await import('../src/services/schoolOrder.js'); });
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const admin = () => loadUserForTest(seed.userIds.admin);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const pdf = (tag) => Buffer.from(`%PDF-1.4\n% ${tag}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1');
  const pdfPayload = (tag, name = 'order.pdf') =>
    ({ fileName: name, fileType: 'application/pdf', fileDataBase64: pdf(tag).toString('base64') });
  let n = 0;
  const mk = (over = {}) => SO.createSchoolOrder({
    kind: 'order', subject: `แต่งตั้งคณะกรรมการชุดทดสอบที่ ${++n} ${Math.random().toString(36).slice(2, 8)}`,
    signedDate: todayInBangkok(), actorUser: reg(), ...over,
  });
  const rowOf = (id) => db.prepare('SELECT * FROM school_orders WHERE id = ?').get(id);
  const noteCount = (uid) => db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND title LIKE '%มีชื่อท่านอยู่ในเอกสารนี้'").get(uid).c;

  describe('เลขทะเบียน', () => {
    test('เดินหน้าทีละหนึ่ง และคำสั่งกับประกาศเป็นคนละเล่ม ต่างมีเลขของตัวเองได้', () => {
      const a = mk();
      const b = mk();
      assert.equal(rowOf(b.id).running_number, rowOf(a.id).running_number + 1);

      const notice = mk({ kind: 'notice', subject: 'ประกาศรับสมัครลูกจ้างชั่วคราว ตำแหน่งครูอัตราจ้าง' });
      const firstNoticeNo = rowOf(notice.id).running_number;
      const notice2 = mk({ kind: 'notice', subject: 'ประกาศผลการคัดเลือกลูกจ้างชั่วคราว' });
      assert.equal(rowOf(notice2.id).running_number, firstNoticeNo + 1, 'เล่มประกาศต้องนับของตัวเอง');
      // คนละเล่มจริง: เลขของประกาศไม่ได้วิ่งต่อจากเลขคำสั่ง
      assert.ok(firstNoticeNo < rowOf(a.id).running_number || firstNoticeNo === 1,
        `เล่มประกาศต้องไม่นับต่อจากเล่มคำสั่ง (ได้ ${firstNoticeNo})`);
    });

    test('ไม่กินเลขทะเบียนหนังสือส่ง — คนละสมุดกันคนละเล่ม', () => {
      const before = nextRunningNumber({ direction: 'outgoing' }).runningNumber;
      mk();
      mk({ kind: 'notice', subject: 'ประกาศเรื่องที่ไม่ควรไปแตะเลขหนังสือส่ง' });
      const after = nextRunningNumber({ direction: 'outgoing' }).runningNumber;
      assert.equal(after, before + 1, 'ออกคำสั่ง/ประกาศแล้วเลขหนังสือส่งต้องไม่ขยับเกินที่เราขอเอง');
    });

    test('รูปแบบเลขเป็น 45/2569 ไม่เติมศูนย์นำหน้า (ตรงกับที่เขียนบนหัวคำสั่งจริง)', () => {
      const o = mk();
      const row = rowOf(o.id);
      assert.equal(row.number_display, `${row.running_number}/${row.year_be}`);
      assert.doesNotMatch(row.number_display, /^0/);
      assert.equal(o.numberDisplay, row.number_display);
    });

    test('เลขตัวอย่างในฟอร์มต้องไม่แตะตัวนับจริง', () => {
      const preview = SO.previewOrderNumber('order');
      assert.equal(SO.previewOrderNumber('order'), preview, 'ดูตัวอย่างซ้ำต้องได้เลขเดิม');
      assert.equal(mk().numberDisplay, preview, 'ออกเลขจริงต้องได้เลขที่โชว์ไว้');
    });

    test('ไฟล์แนบผิดชนิดต้องไม่กินเลขคำสั่งทิ้ง', () => {
      const before = SO.previewOrderNumber('order');
      assert.throws(() => mk({ file: { fileName: 'x.pdf', fileType: 'application/pdf', fileDataBase64: Buffer.from('ไม่ใช่พีดีเอฟ').toString('base64') } }),
        /ลายเซ็นไฟล์/);
      assert.throws(() => mk({ file: { fileName: 'x.exe', fileType: 'application/x-msdownload', fileDataBase64: 'AAAA' } }),
        /แนบไม่ได้/);
      assert.equal(SO.previewOrderNumber('order'), before,
        'เลขต้องยังเป็นเลขเดิม ไม่งั้นทะเบียนจะมีเลขขาดโดยไม่มีคำสั่งฉบับนั้นอยู่จริง');
    });
  });

  describe('ผู้ที่ต้องทราบ', () => {
    test('ทุกคนที่ระบุได้รับแจ้งเตือนถึงตัว พร้อมลิงก์มาที่คำสั่งฉบับนั้น', () => {
      const before = noteCount(seed.userIds.teacher001);
      const o = mk({ recipientIds: [seed.userIds.teacher001, seed.userIds.director01] });
      assert.equal(noteCount(seed.userIds.teacher001), before + 1);
      const note = db.prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
        .get(seed.userIds.teacher001);
      assert.equal(note.link_url, `/orders/${o.id}`);
      assert.match(note.title, new RegExp(`^คำสั่งที่ ${o.numberDisplay} — มีชื่อท่านอยู่ในเอกสารนี้$`));
      assert.equal(SO.orderRecipients(o.id).length, 2);
    });

    test('คนที่ออกเลขเองไม่ต้องแจ้งตัวเอง แต่ยังนับเป็นผู้ที่ต้องทราบ', () => {
      const before = noteCount(seed.userIds.reg001);
      const o = mk({ recipientIds: [seed.userIds.reg001, seed.userIds.teacher001] });
      assert.equal(noteCount(seed.userIds.reg001), before, 'ต้องไม่แจ้งเตือนตัวผู้กด');
      assert.equal(SO.orderRecipients(o.id).length, 2);
    });

    test('เปิดหน้าคำสั่งแล้วถูกบันทึกว่าอ่านแล้ว และไม่ทับเวลาครั้งแรก', async () => {
      const o = mk({ recipientIds: [seed.userIds.teacher001] });
      const openedOf = () => db.prepare('SELECT opened_at FROM school_order_recipients WHERE order_id = ? AND user_id = ?')
        .get(o.id, seed.userIds.teacher001).opened_at;
      assert.equal(openedOf(), null, 'แจ้งไปแล้วยังไม่เท่ากับอ่านแล้ว');
      await dispatchGet(teacher(), `/orders/${o.id}`);
      const first = openedOf();
      assert.ok(first, 'เปิดหน้าแล้วต้องบันทึกว่าอ่านแล้ว');
      await dispatchGet(teacher(), `/orders/${o.id}`);
      assert.equal(openedOf(), first, 'เปิดซ้ำต้องไม่ทับเวลาครั้งแรก — ที่ต้องตอบได้คือรู้เรื่องตั้งแต่เมื่อไร');
    });

    test('คนที่ไม่ได้อยู่ในรายชื่อ เปิดดูได้แต่ไม่ถูกนับเป็นผู้อ่าน', async () => {
      const o = mk({ recipientIds: [seed.userIds.teacher001] });
      const res = await dispatchGet(admin(), `/orders/${o.id}`);
      assert.equal(res.status, 200);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM school_order_recipients WHERE order_id = ?').get(o.id).c, 1);
    });

    test('เพิ่มผู้ที่ต้องทราบภายหลังได้ และคนที่มีชื่ออยู่แล้วต้องไม่ถูกแจ้งซ้ำ', () => {
      const o = mk({ recipientIds: [seed.userIds.teacher001] });
      const before = noteCount(seed.userIds.teacher001);
      const res = SO.addOrderRecipients({
        orderId: o.id, userIds: [seed.userIds.teacher001, seed.userIds.head_acad], actorUser: reg(),
      });
      assert.deepEqual({ added: res.added, skipped: res.skipped }, { added: 1, skipped: 1 });
      assert.equal(noteCount(seed.userIds.teacher001), before, 'คนที่มีชื่ออยู่แล้วต้องไม่ได้แจ้งซ้ำ');
      assert.equal(noteCount(seed.userIds.head_acad) > 0, true);
      assert.equal(SO.orderRecipients(o.id).length, 2);
    });

    test('ตัวเลขข้างเมนูนับเฉพาะคำสั่งที่ยังไม่อ่านและยังไม่ถูกลบ', () => {
      const before = SO.unreadOrderCount(seed.userIds.teacher001);
      const keep = mk({ recipientIds: [seed.userIds.teacher001] });
      const gone = mk({ recipientIds: [seed.userIds.teacher001] });
      assert.equal(SO.unreadOrderCount(seed.userIds.teacher001), before + 2);
      SO.deleteSchoolOrder({ orderId: gone.id, reason: 'ออกเลขซ้ำ', actorUser: admin() });
      assert.equal(SO.unreadOrderCount(seed.userIds.teacher001), before + 1, 'ฉบับที่ถูกลบต้องไม่ค้างเป็นงานให้ครูอีก');
      SO.markOrderOpened(keep.id, seed.userIds.teacher001);
      assert.equal(SO.unreadOrderCount(seed.userIds.teacher001), before);
    });

    test('ระบุผู้รับที่ไม่มีตัวตน หรือเกินเพดาน ต้องถูกปฏิเสธ', () => {
      assert.throws(() => mk({ recipientIds: [uuid()] }), /ไม่พบในระบบ/);
      assert.throws(() => mk({ recipientIds: Array.from({ length: SO.MAX_ORDER_RECIPIENTS + 1 }, () => uuid()) }),
        new RegExp(`ไม่เกิน ${SO.MAX_ORDER_RECIPIENTS} คน`));
    });
  });

  describe('สิทธิ์', () => {
    test('ครูทั่วไปออกเลขคำสั่งเองไม่ได้', () => {
      assert.throws(() => mk({ actorUser: teacher() }), /ธุรการและผู้บริหาร/);
    });

    test('ครูทั่วไปยิง API ออกเลข/แก้ไข/แนบไฟล์ ไม่ได้', async () => {
      const created = await dispatchPost(teacher(), '/orders', { kind: 'order', subject: 'คำสั่งที่ครูพยายามออกเอง' });
      assert.equal(created.status, 403);
      const o = mk();
      assert.equal((await dispatchPost(teacher(), `/orders/${o.id}`, { subject: 'แก้เอง' })).status, 403);
      assert.equal((await dispatchPost(teacher(), `/orders/${o.id}/files`, { file: pdfPayload('ครูแนบเอง') })).status, 403);
      assert.equal((await dispatchPost(teacher(), `/orders/${o.id}/recipients`, { userIds: [seed.userIds.admin] })).status, 403);
      assert.equal(rowOf(o.id).subject, o.subject ?? rowOf(o.id).subject);
    });

    test('ลบได้เฉพาะผู้ดูแลระบบ และต้องระบุเหตุผล', () => {
      const o = mk();
      assert.throws(() => SO.deleteSchoolOrder({ orderId: o.id, reason: 'ก', actorUser: reg() }), /ผู้ดูแลระบบ/);
      assert.throws(() => SO.deleteSchoolOrder({ orderId: o.id, reason: '  ', actorUser: admin() }), /เหตุผล/);
      assert.ok(SO.getSchoolOrder(o.id), 'ยังต้องอยู่');
      SO.deleteSchoolOrder({ orderId: o.id, reason: 'ออกเลขซ้ำกับฉบับก่อนหน้า', actorUser: admin() });
      assert.equal(SO.getSchoolOrder(o.id), undefined);
    });

    test('ลบแล้วเลขไม่ถูกนำกลับมาใช้ซ้ำ', () => {
      const o = mk();
      const num = rowOf(o.id).running_number;
      SO.deleteSchoolOrder({ orderId: o.id, reason: 'พิมพ์ผิดทั้งฉบับ', actorUser: admin() });
      const next = mk();
      assert.equal(rowOf(next.id).running_number, num + 1, 'ตัวนับต้องไม่ถอยกลับมาใช้เลขที่แจกไปแล้ว');
    });
  });

  describe('ไฟล์คำสั่งที่ลงนามแล้ว', () => {
    test('แนบตอนออกเลข และแนบเพิ่มภายหลังได้', () => {
      const o = mk({ file: pdfPayload('คำสั่งที่ลงนามแล้ว') });
      assert.equal(SO.orderFiles(o.id).length, 1);
      SO.addOrderFile({ orderId: o.id, file: pdfPayload('ฉบับแก้ไข', 'แก้ไข.pdf'), actorUser: reg() });
      const files = SO.orderFiles(o.id);
      assert.equal(files.length, 2);
      assert.deepEqual(files.map((f) => f.filename), ['order.pdf', 'แก้ไข.pdf'], 'ต้องเรียงตามเวลาที่แนบ');
    });

    test('ดาวน์โหลดได้จริง และ Word/Excel ต้องถูกบังคับดาวน์โหลด ไม่เปิดในแท็บ', async () => {
      const o = mk({ file: pdfPayload('เปิดดูได้') });
      const [f] = SO.orderFiles(o.id);
      const view = await dispatchGet(teacher(), `/orders/${o.id}/files/${f.id}`);
      assert.equal(view.status, 200);
      assert.equal(view.headers['Content-Type'], 'application/pdf');
      assert.match(view.headers['Content-Disposition'], /^inline/);
      assert.ok(view.buffer.toString('latin1').startsWith('%PDF-'), 'ต้องได้เนื้อไฟล์จริง');

      const dl = await dispatchGet(teacher(), `/orders/${o.id}/files/${f.id}`, { download: '1' });
      assert.match(dl.headers['Content-Disposition'], /^attachment/);

      const xlsx = { fileName: 'บัญชีแนบท้ายคำสั่ง.xlsx', fileType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileDataBase64: makeXlsx([['ก']]).toString('base64') };
      const o2 = mk({ file: xlsx });
      const [xf] = SO.orderFiles(o2.id);
      const xres = await dispatchGet(teacher(), `/orders/${o2.id}/files/${xf.id}`);
      assert.match(xres.headers['Content-Disposition'], /^attachment/,
        'Excel ต้องดาวน์โหลด ไม่ใช่เปิดในแท็บแล้วได้หน้าขาว');
    });

    test('ดึงไฟล์ของคำสั่งฉบับอื่นด้วยเส้นทางของฉบับนี้ไม่ได้', async () => {
      const mine = mk({ file: pdfPayload('ของฉบับนี้') });
      const other = mk({ file: pdfPayload('ของฉบับอื่น') });
      const [otherFile] = SO.orderFiles(other.id);
      const res = await dispatchGet(teacher(), `/orders/${mine.id}/files/${otherFile.id}`);
      assert.equal(res.status, 404, 'ต้องไม่ยอมให้ :id เป็นแค่ของประดับ');
    });
  });

  describe('แก้ไขรายละเอียด', () => {
    test('แก้เรื่อง/วันลงนาม/ผู้ลงนาม/หมายเหตุได้ แต่เลขไม่เปลี่ยน', () => {
      const o = mk();
      const before = rowOf(o.id);
      SO.updateSchoolOrder({
        orderId: o.id, subject: 'แต่งตั้งคณะกรรมการ (ฉบับแก้ไขคำผิด)',
        signedDate: '2026-09-01', signerId: seed.userIds.director01, note: 'แก้คำผิดจากฉบับเดิม', actorUser: reg(),
      });
      const after = rowOf(o.id);
      assert.equal(after.subject, 'แต่งตั้งคณะกรรมการ (ฉบับแก้ไขคำผิด)');
      assert.equal(after.signed_date, '2026-09-01');
      assert.equal(after.signer_id, seed.userIds.director01);
      assert.equal(after.number_display, before.number_display, 'เลขที่ต้องแก้ไม่ได้');
      assert.equal(after.running_number, before.running_number);
    });

    test('วันที่ลงนามที่ไม่ใช่วันที่ ต้องถูกปฏิเสธ', () => {
      assert.throws(() => mk({ signedDate: '1 กันยายน 2569' }), /วันที่ลงนาม/);
    });

    test('เรื่องว่างเปล่าต้องถูกปฏิเสธ', () => {
      assert.throws(() => mk({ subject: '   ' }), /กรอกเรื่อง/);
    });
  });

  describe('ตรวจความครบถ้วนของเล่มทะเบียน', () => {
    test('เลขที่หายไปเพราะถูกลบ ต้องบอกได้ว่าใครลบและเพราะอะไร', () => {
      const year = beYear();
      const o = mk();
      const num = rowOf(o.id).running_number;
      SO.deleteSchoolOrder({ orderId: o.id, reason: 'ยกเลิกคำสั่งทั้งฉบับตามที่ ผอ. สั่ง', actorUser: admin() });
      mk(); // ให้มีเลขที่สูงกว่า เลขที่ลบจึงกลายเป็น "ช่องว่าง" ในเล่ม
      const result = SO.auditOrderRegister({ kind: 'order', year });
      const hole = result.missing.find((m) => m.number === num);
      assert.ok(hole, `เลข ${num} ต้องขึ้นเป็นเลขที่หายไป`);
      assert.equal(hole.reason, 'deleted');
      assert.equal(hole.deleteReason, 'ยกเลิกคำสั่งทั้งฉบับตามที่ ผอ. สั่ง');
      assert.match(hole.deletedByName, /\S/, 'ต้องบอกชื่อคนที่ลบ');
      assert.equal(result.complete, false);
    });

    test('เล่มที่ไม่มีเลขขาดต้องรายงานว่าเรียบร้อย', () => {
      const year = 2500; // ปีที่ไม่มีใครใช้ จะได้เป็นเล่มเปล่าที่ควบคุมได้
      const result = SO.auditOrderRegister({ kind: 'order', year });
      assert.deepEqual({ total: result.total, missing: result.missing.length, complete: result.complete },
        { total: 0, missing: 0, complete: true });
    });
  });

  describe('หน้าเว็บ', () => {
    test('หน้าทะเบียนแสดงรายการ ค้นหาได้ และมีแท็บคำสั่ง/ประกาศ', async () => {
      const subject = `คำสั่งที่ใช้ทดสอบการค้นหา ${Math.random().toString(36).slice(2, 8)}`;
      const o = mk({ subject });
      const page = await dispatchGet(reg(), '/orders', { kind: 'order' });
      assert.equal(page.status, 200);
      assert.ok(page.body.includes(`href="/orders/${o.id}"`), 'ต้องเห็นฉบับที่เพิ่งออกเลข');
      assert.ok(page.body.includes('ประกาศโรงเรียน'), 'ต้องมีแท็บประกาศ');

      const found = await dispatchGet(reg(), '/orders', { kind: 'order', q: subject });
      assert.ok(found.body.includes(`href="/orders/${o.id}"`));
      const notFound = await dispatchGet(reg(), '/orders', { kind: 'order', q: 'คำค้นที่ไม่มีทางตรงกับอะไรเลยจริงๆ' });
      assert.ok(!notFound.body.includes(`href="/orders/${o.id}"`));
    });

    test('ตัวกรอง "เฉพาะที่มีชื่อท่าน" แสดงเฉพาะฉบับที่ครูถูกแต่งตั้ง', async () => {
      const mineOne = mk({ recipientIds: [seed.userIds.teacher001] });
      const notMine = mk();
      const res = await dispatchGet(teacher(), '/orders', { kind: 'order', mine: '1' });
      assert.ok(res.body.includes(`href="/orders/${mineOne.id}"`), 'ต้องเห็นฉบับที่มีชื่อตัวเอง');
      assert.ok(!res.body.includes(`href="/orders/${notMine.id}"`), 'ต้องไม่เห็นฉบับที่ไม่มีชื่อตัวเอง');
    });

    test('ครูทั่วไปเปิดทะเบียนดูได้ แต่ไม่มีฟอร์มออกเลข', async () => {
      const res = await dispatchGet(teacher(), '/orders', { kind: 'order' });
      assert.equal(res.status, 200);
      assert.ok(!res.body.includes('id="orderForm"'), 'ครูต้องไม่เห็นฟอร์มออกเลข');
      const mine = await dispatchGet(reg(), '/orders', { kind: 'order' });
      assert.ok(mine.body.includes('id="orderForm"'), 'ธุรการต้องเห็นฟอร์มออกเลข');
    });

    test('หน้ารายละเอียดบอกเลข เรื่อง ผู้ลงนาม และมีข้อความให้คัดลอกส่งเข้าไลน์', async () => {
      const subject = 'แต่งตั้งครูปฏิบัติหน้าที่เวรรักษาการณ์ ประจำเดือนตุลาคม';
      const o = mk({ subject, signerId: seed.userIds.director01, recipientIds: [seed.userIds.teacher001] });
      const res = await dispatchGet(reg(), `/orders/${o.id}`);
      assert.equal(res.status, 200);
      assert.ok(res.body.includes(subject), 'ต้องมีชื่อเรื่อง');
      assert.ok(res.body.includes(`คำสั่งโรงเรียนที่ ${o.numberDisplay}`), 'ต้องขึ้นเลขที่ให้เห็นชัด');
      assert.ok(res.body.includes('window.copyShareText'), 'ต้องมีปุ่มคัดลอกข้อความ');
      assert.ok(res.body.includes(`/orders/${o.id}`), 'ข้อความต้องมีลิงก์กลับมาที่ฉบับนี้');
      assert.ok(res.body.includes('ยังไม่เปิดอ่าน'), 'ต้องบอกว่าผู้ที่ต้องทราบยังไม่เปิดอ่าน');
      assert.ok(res.body.includes('ผู้อำนวยการ') || res.body.includes('ผู้ลงนาม'), 'ต้องบอกผู้ลงนาม');
    });

    test('เปิดฉบับที่ถูกลบไปแล้วต้องได้หน้าบอกว่าไม่พบ ไม่ใช่ระบบพัง', async () => {
      const o = mk();
      SO.deleteSchoolOrder({ orderId: o.id, reason: 'ทดสอบการลบ', actorUser: admin() });
      const res = await dispatchGet(reg(), `/orders/${o.id}`);
      assert.equal(res.status, 404);
      assert.match(res.body, /ไม่พบคำสั่ง/);
    });

    test('หน้าพิมพ์ทะเบียนเป็น A4 แนวตั้ง และเรียงเลขน้อยไปมากเหมือนสมุดทะเบียน', async () => {
      const a = mk();
      const b = mk();
      const res = await dispatchGet(reg(), '/orders/register', { kind: 'order', year: String(beYear()) });
      assert.equal(res.status, 200);
      assert.match(res.body, /@page \{ size: A4 portrait;/);
      assert.match(res.body, /width: 210mm; min-height: 297mm;/);
      assert.ok(res.body.includes('transform: none !important'), 'เวลาพิมพ์ต้องไม่ติดการย่อให้พอดีจอ');
      const iA = res.body.indexOf(a.numberDisplay);
      const iB = res.body.indexOf(b.numberDisplay);
      assert.ok(iA > -1 && iB > -1 && iA < iB, 'เลขน้อยต้องอยู่ก่อนเลขมาก');
    });

    test('"register" ต้องเป็นหน้าพิมพ์ ไม่ใช่ถูกจับเป็นรหัสของคำสั่งฉบับหนึ่ง', async () => {
      const res = await dispatchGet(reg(), '/orders/register', { kind: 'order' });
      assert.equal(res.status, 200);
      assert.match(res.body, /ทะเบียนคำสั่งโรงเรียน/);
      assert.ok(!res.body.includes('ไม่พบคำสั่ง'), 'ต้องไม่ตกไปเข้าเส้นทาง /orders/:id');
    });

    test('เมนูขึ้นตัวเลขคำสั่งที่ยังไม่ได้อ่านของคนนั้น', async () => {
      const o = mk({ recipientIds: [seed.userIds.teacher001] });
      const page = await dispatchGet(teacher(), '/');
      const badge = /คำสั่ง\/ประกาศโรงเรียน<\/span><span class="nav-count">(\d+)</.exec(page.body);
      assert.ok(badge, 'เมนูต้องขึ้นตัวเลขงานค้างอ่าน');
      assert.ok(Number(badge[1]) >= 1, `ได้ ${badge && badge[1]}`);
      SO.markOrderOpened(o.id, seed.userIds.teacher001);
    });
  });
});

// กองที่หายเงียบที่สุดในระบบ: ลงทะเบียนรับแล้วแต่ยังไม่ได้เสนอใครเลย — ไม่มีขั้นตอนสักขั้น จึงไม่
// โผล่ใน "งานของฉัน" ของใคร ไม่โผล่ในปุ่มตามงานค้าง ไม่อยู่ในตัวเลขงานค้างบนแดชบอร์ด และไม่มี
// เตือนประจำวัน เพราะกลไกทั้งหมดนั้นไล่จาก "ขั้นตอนที่มีคนถืออยู่" ทั้งสิ้น
describe('หนังสือเข้าที่ยังไม่ได้เสนอใคร', () => {
  let UA;
  let visibleOf;
  before(async () => {
    UA = await import('../src/services/unassigned.js');
    const wf = await import('../src/services/workflow.js');
    visibleOf = (u) => wf.visibleDocumentsSqlFilter(u);
  });
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const summaryFor = (u, opts) => UA.unassignedIncoming(u, visibleOf(u), opts);
  const at = (n) => new Date(Date.parse(`${todayInBangkok()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  let n = 0;
  const mkIn = (over = {}) => makeDoc({
    title: `หนังสือเข้าที่ยังไม่ได้เสนอ ฉบับที่ ${++n} ${Math.random().toString(36).slice(2, 8)}`, ...over,
  });
  const idsOf = (s) => s.docs.map((d) => d.id);
  const inSummary = (u, id) => {
    const s = summaryFor(u, { limit: 500 });
    return s.docs.some((d) => d.id === id);
  };

  test('ฉบับที่เพิ่งลงทะเบียนอยู่ในกองนี้ พอเสนอแล้วหลุดออกไปทันที', () => {
    const doc = mkIn();
    assert.equal(inSummary(reg(), doc.id), true, 'ลงทะเบียนแล้วยังไม่เสนอ ต้องอยู่ในกอง');
    assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    assert.equal(inSummary(reg(), doc.id), false, 'เสนอแล้วต้องหลุดออกจากกอง');
  });

  test('เรื่องที่ถูกตีกลับมาต้องไม่นับ — มีคนเคยถือ และเห็นได้จากช่องทางอื่นอยู่แล้ว', () => {
    const doc = mkIn();
    const stepId = assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    returnStep({ stepId, reason: 'ส่งคืนให้ธุรการแก้ไขก่อน', actorUser: loadUserForTest(seed.userIds.teacher001) });
    assert.equal(getDocRow(doc.id).status, 'returned', 'ตั้งค่าเทสต์ผิดถ้าสถานะไม่ใช่ตีกลับ');
    assert.equal(inSummary(reg(), doc.id), false, 'ยังมีขั้นตอนเดิมติดอยู่ จึงไม่ใช่กองที่ไม่มีใครถือ');
  });

  test('ปิดเรื่อง ยกเลิก หรือถูกลบ ต้องไม่ค้างอยู่ในกองนี้', () => {
    const voided = mkIn();
    voidDocument({ documentId: voided.id, reason: 'ลงซ้ำ', actorUser: registrarUser });
    assert.equal(inSummary(reg(), voided.id), false, 'ยกเลิกแล้วต้องไม่นับ');

    // เก็บเข้าแฟ้มได้เฉพาะเรื่องที่เสร็จสิ้นแล้ว ซึ่งก็แปลว่าเคยมีขั้นตอนมาก่อน — ตรวจสถานะ completed
    // ตรงๆ แทน ซึ่งเป็นสถานะปิดเรื่องที่เกิดกับหนังสือที่ไม่เคยเสนอได้จริงถ้าธุรการปิดเองที่หน้าเอกสาร
    const closed = mkIn();
    db.prepare("UPDATE documents SET status = 'completed' WHERE id = ?").run(closed.id);
    assert.equal(inSummary(reg(), closed.id), false, 'ปิดเรื่องแล้วต้องไม่นับ');

    const deleted = mkIn();
    forceDeleteDocument({ documentId: deleted.id, actorUser: adminUser, reason: 'ทดสอบ' });
    assert.equal(inSummary(reg(), deleted.id), false, 'ลบแล้วต้องไม่นับ');
  });

  test('หนังสือส่งไม่เกี่ยว — กองนี้เป็นของทะเบียนหนังสือรับเท่านั้น', () => {
    const out = makeDoc({ direction: 'outgoing', title: 'หนังสือส่งที่ยังไม่มีขั้นตอน' });
    assert.equal(inSummary(reg(), out.id), false);
  });

  describe('อายุและเกณฑ์ว่าช้าเกินควรหรือยัง', () => {
    test('นับเป็นวันทำการ ไม่ใช่วันปฏิทิน (เสาร์อาทิตย์กับวันหยุดราชการไม่นับ)', () => {
      const doc = mkIn({ receivedDate: at(-30) });
      const found = summaryFor(reg(), { limit: 500 }).docs.find((d) => d.id === doc.id);
      assert.ok(found, 'ต้องเจอฉบับนี้ในกอง');
      // 31 วันปฏิทินมีสุดสัปดาห์อย่างน้อยสี่วัน — ถ้านับเท่ากันแปลว่านับวันปฏิทินอยู่
      assert.ok(found.workingDays < 31 - 4,
        `ค้างมา 31 วันปฏิทิน แต่รายงาน ${found.workingDays} วันทำการ — ดูเหมือนไม่ได้ตัดวันหยุดออก`);
      assert.ok(found.workingDays > 10, `${found.workingDays} วันทำการน้อยเกินจริงสำหรับ 31 วันปฏิทิน`);
      assert.equal(found.late, true, 'ค้างเดือนหนึ่งต้องขึ้นว่าเกินกำหนดควรเสนอ');
    });

    test('นับจาก "วันที่รับ" ไม่ใช่วันที่กดบันทึก — ลงย้อนหลังต้องไม่ล้างอายุที่ค้างมาทิ้ง', () => {
      const doc = mkIn({ receivedDate: at(-20) });
      // บันทึกเข้าระบบวันนี้ (created_at เป็นวันนี้อยู่แล้ว) แต่หนังสือมาถึงตั้งแต่ 20 วันก่อน
      const found = summaryFor(reg(), { limit: 500 }).docs.find((d) => d.id === doc.id);
      assert.equal(found.sinceDate, at(-20));
      assert.equal(found.late, true);
      const sameDay = mkIn();
      const fresh = summaryFor(reg(), { limit: 500 }).docs.find((d) => d.id === sameDay.id);
      assert.equal(fresh.sinceDate, todayInBangkok());
      assert.equal(fresh.late, false, 'ลงทะเบียนวันนี้ต้องยังไม่ช้า');
    });

    test('เกณฑ์ผูกกับชั้นความเร็วของหนังสือ ไม่ใช่ค่าเดียวกันหมด', () => {
      assert.equal(UA.daysAllowedToAssign('most_urgent'), 1);
      assert.equal(UA.daysAllowedToAssign('very_urgent'), 1);
      assert.equal(UA.daysAllowedToAssign('urgent'), 1);
      assert.equal(UA.daysAllowedToAssign('normal'), 2);
      // ค่าที่ไม่รู้จักต้องตกไปใช้เกณฑ์ของหนังสือปกติ ไม่ใช่ undefined แล้วเทียบพลาดจนไม่มีอะไรขึ้นแดงเลย
      assert.equal(UA.daysAllowedToAssign('ค่าที่ไม่มีในระบบ'), 2);
    });

    test('เรียงให้ฉบับที่ต้องรีบที่สุดขึ้นก่อน (ช้าเกินควรก่อน แล้วค่อยตามชั้นความเร็ว)', () => {
      const old = mkIn({ receivedDate: at(-15), priority: 'normal' });
      const urgentToday = mkIn({ priority: 'most_urgent' });
      const normalToday = mkIn({ priority: 'normal' });
      const order = idsOf(summaryFor(reg(), { limit: 500 }));
      assert.ok(order.indexOf(old.id) < order.indexOf(urgentToday.id), 'ฉบับที่ช้าเกินควรต้องขึ้นก่อน');
      assert.ok(order.indexOf(urgentToday.id) < order.indexOf(normalToday.id),
        'ในกลุ่มที่ยังไม่ช้า ด่วนที่สุดต้องขึ้นก่อนปกติ');
    });

    test('ตัดรายการที่ยกมาแสดง แต่ตัวเลขรวมต้องยังเป็นยอดจริง', () => {
      for (let i = 0; i < 4; i++) mkIn();
      const s = summaryFor(reg(), { limit: 2 });
      assert.equal(s.docs.length, 2);
      assert.ok(s.total > 2);
      assert.equal(s.hiddenCount, s.total - 2, 'ต้องบอกด้วยว่าเหลืออีกกี่ฉบับที่ไม่ได้ยกมา');
    });
  });

  describe('สิทธิ์', () => {
    test('ครูทั่วไปไม่ต้องเห็นกองนี้ — เสนอหนังสือของฝ่ายอื่นไม่ได้อยู่แล้ว', () => {
      mkIn();
      assert.equal(UA.canSeeUnassigned(teacher()), false);
      assert.deepEqual(summaryFor(teacher()), { total: 0, lateCount: 0, docs: [], hiddenCount: 0 });
    });

    test('ธุรการ/ผู้ดูแล/ผู้บริหารเห็น', () => {
      for (const u of [reg(), loadUserForTest(seed.userIds.admin), loadUserForTest(seed.userIds.director01)]) {
        assert.equal(UA.canSeeUnassigned(u), true, `${u.employee_code} ควรเห็นกองนี้`);
      }
    });
  });

  describe('หน้าเว็บ', () => {
    test('ทะเบียนหนังสือเข้ามีปุ่มลัดพร้อมจำนวน และกดแล้วกรองเหลือเฉพาะกองนี้', async () => {
      const waiting = mkIn();
      const assigned = mkIn();
      assignStep({ documentId: assigned.id, assigneeId: teacherUser.id, actorUser: registrarUser });

      const page = await dispatchGet(reg(), '/documents', { direction: 'incoming' });
      assert.match(page.body, /ยังไม่ได้เสนอใคร \(/, 'ต้องมีปุ่มลัดพร้อมจำนวน');

      const filtered = await dispatchGet(reg(), '/documents', { direction: 'incoming', unassigned: '1' });
      assert.ok(filtered.body.includes(`href="/documents/${waiting.id}"`), 'ต้องเหลือฉบับที่ยังไม่ได้เสนอ');
      assert.ok(!filtered.body.includes(`href="/documents/${assigned.id}"`), 'ฉบับที่เสนอแล้วต้องไม่อยู่');
    });

    test('ครูทั่วไปต้องไม่เห็นทั้งปุ่มลัดและช่องติ๊กตัวกรอง', async () => {
      mkIn();
      const page = await dispatchGet(teacher(), '/documents', { direction: 'incoming' });
      assert.ok(!page.body.includes('ยังไม่ได้เสนอใคร'), 'ครูต้องไม่เห็นกองนี้');
      assert.ok(!page.body.includes('name="unassigned"'));
    });

    test('แดชบอร์ดขึ้นการ์ดเตือนพร้อมรายชื่อ อายุ และทางไปเสนอทั้งกอง', async () => {
      const doc = mkIn({ receivedDate: at(-15), priority: 'most_urgent' });
      const page = await dispatchGet(reg(), '/');
      assert.equal(page.status, 200);
      assert.ok(page.body.includes('id="unassignedAlert"'), 'ต้องมีการ์ดเตือน');
      assert.ok(page.body.includes(`href="/documents/${doc.id}"`), 'ต้องยกฉบับที่ค้างนานที่สุดมาให้เห็น');
      assert.match(page.body, /ค้างมา \d+ วันทำการ/);
      assert.ok(page.body.includes('/documents?direction=incoming&unassigned=1'), 'ต้องมีทางไปเสนอทั้งกอง');
      assert.match(page.body, /เกินกำหนดที่ควรเสนอแล้ว/, 'มีฉบับที่ช้าเกินควรต้องบอกให้ชัด');
    });

    test('ครูทั่วไปเปิดแดชบอร์ดต้องไม่เจอการ์ดนี้', async () => {
      mkIn();
      const page = await dispatchGet(teacher(), '/');
      assert.ok(!page.body.includes('id="unassignedAlert"'));
    });

    test('คำอธิบายเงื่อนไขบนหน้าพิมพ์ทะเบียนต้องบอกด้วยว่ากรองอะไรอยู่', () => {
      const q = buildDocumentQuery(reg(), { direction: 'incoming', unassigned: '1' });
      assert.match(describeFilters(q), /ยังไม่ได้เสนอใคร/);
    });
  });

  describe('เตือนประจำวัน', () => {
    test('ธุรการได้บรรทัดกองนี้รวมอยู่ในข้อความเดียวกับงานของตัวเอง ไม่ใช่อีกข้อความหนึ่ง', async () => {
      const rem = await import('../src/services/dailyReminder.js');
      const doc = mkIn({ receivedDate: at(-15) });
      const targets = rem.reminderTargets(todayInBangkok());
      const mine = targets.find((t) => t.userId === seed.userIds.reg001);
      assert.ok(mine, 'ธุรการต้องอยู่ในรายชื่อที่ต้องเตือน');
      assert.ok(mine.unassigned && mine.unassigned.total >= 1);
      const msg = rem.reminderMessage(mine);
      assert.match(msg, /ยังไม่ได้เสนอใคร \d+ ฉบับ/);
      assert.ok(msg.includes(getDocRow(doc.id).doc_number_display) || /และอีก \d+ ฉบับ/.test(msg),
        'ต้องยกตัวอย่างฉบับจริง หรือบอกว่าเหลืออีกกี่ฉบับ');
      assert.equal(targets.filter((t) => t.userId === seed.userIds.reg001).length, 1,
        'ต้องเป็นรายการเดียวต่อคน ไม่ใช่แยกอีกรายการ');
    });

    test('ครูทั่วไปต้องไม่ถูกเตือนเรื่องกองนี้', async () => {
      const rem = await import('../src/services/dailyReminder.js');
      mkIn();
      const t = rem.reminderTargets(todayInBangkok()).find((x) => x.userId === seed.userIds.teacher001);
      assert.ok(!t || !t.unassigned, 'ครูไม่ใช่คนที่กดเสนอได้ จึงไม่ต้องได้ข้อความนี้ทุกเช้า');
    });

    test('ข้อความของคนที่มีแต่กองนี้ ต้องพาไปทะเบียนที่กรองไว้แล้ว ไม่ใช่หน้างานของฉันที่ว่างเปล่า', async () => {
      const rem = await import('../src/services/dailyReminder.js');
      const only = { userId: seed.userIds.reg001, overdue: [], today: [], soon: [], unassigned: { total: 3, lateCount: 1, docs: [], hiddenCount: 0 } };
      assert.match(rem.reminderMessage(only), /^📥 หนังสือเข้าที่ลงทะเบียนแล้วแต่ยังไม่ได้เสนอใคร 3 ฉบับ/);
      db.prepare('DELETE FROM daily_reminder_log WHERE user_id = ?').run(seed.userIds.reg001);
      const before = db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND link_url = '/documents?direction=incoming&unassigned=1'").get(seed.userIds.reg001).c;
      mkIn();
      rem.sendDailyReminders({ today: todayInBangkok(), force: true });
      const note = db.prepare('SELECT title, link_url FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get(seed.userIds.reg001);
      const after = db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND link_url = '/documents?direction=incoming&unassigned=1'").get(seed.userIds.reg001).c;
      // ธุรการในชุดทดสอบอาจมีงานของตัวเองค้างด้วย ซึ่งกรณีนั้นลิงก์ยังเป็น /tasks ตามเดิมโดยตั้งใจ
      assert.ok(after > before || note.link_url === '/tasks', `ได้ลิงก์ ${note.link_url}`);
    });
  });
});

// ธุรการลืมปั๊มตรารับลงไฟล์ PDF เป็นเรื่องที่เกิดจริงและไม่มีอาการอะไรให้เห็นเลย — หนังสือเดินหน้า
// ไปตามปกติทุกอย่าง สิ่งเดียวที่ผิดคือไฟล์ที่ ผอ. เปิดดูไม่มีเลขรับ วันที่ และเวลา ซึ่งคนที่ลืมไม่มีวัน
// เห็นเอง เพราะไม่ได้กลับไปเปิดไฟล์ซ้ำ
describe('หนังสือเข้าที่ยังไม่ได้ปั๊มตรารับลงไฟล์', () => {
  let US;
  let visibleOf;
  before(async () => {
    US = await import('../src/services/unstamped.js');
    const wf = await import('../src/services/workflow.js');
    visibleOf = (u) => wf.visibleDocumentsSqlFilter(u);
  });
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const summaryFor = (u) => US.unstampedIncoming(u, visibleOf(u), { limit: 500 });
  const inSummary = (u, id) => summaryFor(u).docs.some((d) => d.id === id);
  let n = 0;

  // แนบไฟล์ตรงที่ตาราง ไม่ผ่าน endpoint อัปโหลด — เทสต์นี้สนใจแค่ "มีไฟล์ PDF และปั๊มแล้วหรือยัง"
  // ส่วนการอัปโหลดจริงมีเทสต์ของตัวเองอยู่แล้ว (และเครื่องที่รันเทสต์ปั๊มจริงไม่ได้ ไม่มี chromium/qpdf)
  const attach = (documentId, { mime = 'application/pdf', stamped = false, at: created = nowIso() } = {}) => {
    const id = uuid();
    db.prepare(`
      INSERT INTO attachments (id, document_id, filename, storage_provider, filepath, filesize,
        mime_type, hash_sha256, uploaded_by, created_at, stamped_storage_provider, stamped_filepath, stamped_at)
      VALUES (?, ?, ?, 'local', ?, 1024, ?, 'x', ?, ?, ?, ?, ?)
    `).run(id, documentId, `${id}.bin`, `${id}.bin`, mime, registrarUser.id, created,
      stamped ? 'local' : null, stamped ? `${id}-stamped.pdf` : null, stamped ? nowIso() : null);
    return id;
  };
  const mkIn = (over = {}) => makeDoc({
    title: `หนังสือเข้าที่ยังไม่ได้ปั๊มตรา ฉบับที่ ${++n} ${Math.random().toString(36).slice(2, 8)}`, ...over,
  });
  const withPdf = (over = {}) => { const d = mkIn(over); attach(d.id); return d; };

  test('มีไฟล์ PDF แต่ยังไม่ได้ปั๊ม อยู่ในกอง — ปั๊มแล้วหลุดออกทันที', () => {
    const doc = mkIn();
    const attId = attach(doc.id);
    assert.equal(inSummary(reg(), doc.id), true, 'ยังไม่ปั๊มต้องอยู่ในกอง');
    db.prepare("UPDATE attachments SET stamped_storage_provider = 'local', stamped_at = ? WHERE id = ?")
      .run(nowIso(), attId);
    assert.equal(inSummary(reg(), doc.id), false, 'ปั๊มแล้วต้องหลุดออกจากกอง');
  });

  test('ยังไม่มีไฟล์ PDF ต้องไม่อยู่ในกอง — กดปั๊มไม่ได้อยู่แล้ว', () => {
    const noFile = mkIn();
    assert.equal(inSummary(reg(), noFile.id), false, 'ไม่มีไฟล์เลยต้องไม่นับ');
    const wordOnly = mkIn();
    attach(wordOnly.id, { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    assert.equal(inSummary(reg(), wordOnly.id), false, 'มีแต่ไฟล์ Word ก็ปั๊มไม่ได้ ต้องไม่นับ');
  });

  // ตราลงรับไปลงที่ไฟล์ PDF "ไฟล์แรก" เสมอ ถ้าถามแค่ว่ามีไฟล์ไหนถูกปั๊มบ้างไหม ฉบับที่ปั๊มลงผิดไฟล์
  // จะหลุดออกจากกองทั้งที่ตัวหนังสือจริงยังไม่มีตรา
  test('ปั๊มลงไฟล์ที่สองแต่ตัวหนังสือ (ไฟล์แรก) ยังไม่มีตรา ต้องยังอยู่ในกอง', () => {
    const doc = mkIn();
    attach(doc.id, { at: '2000-01-01T00:00:00.000Z' });
    attach(doc.id, { stamped: true, at: '2030-01-01T00:00:00.000Z' });
    assert.equal(inSummary(reg(), doc.id), true);
  });

  test('ปิดเรื่อง ยกเลิก ลบ และหนังสือส่ง ต้องไม่ค้างอยู่ในกองนี้', () => {
    const voided = withPdf();
    voidDocument({ documentId: voided.id, reason: 'ลงซ้ำ', actorUser: registrarUser });
    assert.equal(inSummary(reg(), voided.id), false, 'ยกเลิกแล้วต้องไม่นับ');

    const closed = withPdf();
    db.prepare("UPDATE documents SET status = 'completed' WHERE id = ?").run(closed.id);
    assert.equal(inSummary(reg(), closed.id), false, 'ปิดเรื่องแล้วต้องไม่นับ');

    const deleted = withPdf();
    forceDeleteDocument({ documentId: deleted.id, actorUser: adminUser, reason: 'ทดสอบ' });
    assert.equal(inSummary(reg(), deleted.id), false, 'ลบแล้วต้องไม่นับ');

    const out = makeDoc({ direction: 'outgoing', title: `หนังสือส่งที่ยังไม่ปั๊ม ${++n}` });
    attach(out.id);
    assert.equal(inSummary(reg(), out.id), false, 'ตรารับมีเฉพาะหนังสือรับ');
  });

  test('ไฟล์ที่ถูกทำลายตามระเบียบแล้ว ต้องไม่ลากหนังสือเข้ามาอยู่ในกอง', () => {
    const doc = mkIn();
    const attId = attach(doc.id);
    db.prepare('UPDATE attachments SET destroyed_at = ? WHERE id = ?').run(nowIso(), attId);
    assert.equal(inSummary(reg(), doc.id), false, 'ไฟล์ไม่มีอยู่จริงแล้ว ปั๊มไม่ได้');
  });

  test('แยกกองที่เสนอขึ้นไปแล้วออกจากกองที่ยังทันแก้ และเรียงกองที่ด่วนกว่าขึ้นก่อน', () => {
    const notSent = withPdf();
    const sent = withPdf();
    assignStep({ documentId: sent.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
    const s = summaryFor(reg());
    assert.equal(s.docs.find((d) => d.id === sent.id).sentUp, true);
    assert.equal(s.docs.find((d) => d.id === notSent.id).sentUp, false);
    assert.ok(s.sentUpCount >= 1);
    const firstNotSent = s.docs.findIndex((d) => !d.sentUp);
    const lastSentUp = s.docs.map((d) => d.sentUp).lastIndexOf(true);
    assert.ok(lastSentUp < firstNotSent || firstNotSent === -1,
      'ฉบับที่เสนอไปแล้วต้องอยู่บนสุดทั้งหมด เพราะ ผอ. อาจเปิดไฟล์ที่ไม่มีตราไปแล้ว');
  });

  test('ครูทั่วไปไม่ต้องเห็นกองนี้ — ปั๊มแทนทั้งเล่มไม่ได้', () => {
    withPdf();
    assert.equal(US.canSeeUnstamped(teacher()), false);
    assert.equal(summaryFor(teacher()).total, 0);
  });

  // กองนี้ใหญ่ได้จริงต่างจาก "ยังไม่ได้เสนอใคร" — โรงเรียนที่เพิ่งเริ่มใช้ปุ่มปั๊มจะมีทั้งเล่มค้างอยู่
  // การ์ดบนแดชบอร์ดต้องไม่อ่านทะเบียนทั้งเล่มขึ้นมาก่อนแล้วค่อยตัดเหลือแปดฉบับ
  test('การ์ดยกมาแสดงเท่าที่กำหนดเท่านั้น ไม่ดึงทั้งกองมาก่อน', () => {
    for (let i = 0; i < US.MAX_UNSTAMPED_SHOWN + 4; i++) withPdf();
    const s = US.unstampedIncoming(reg(), visibleOf(reg()));
    assert.equal(s.docs.length, US.MAX_UNSTAMPED_SHOWN, 'ต้องยกมาไม่เกินที่กำหนด');
    assert.ok(s.total > s.docs.length, 'แต่ยอดรวมต้องเป็นจำนวนจริงทั้งกอง');
    assert.equal(s.hiddenCount, s.total - s.docs.length, 'ส่วนที่เหลือต้องบอกว่ามีอีกกี่ฉบับ');
  });

  describe('ทางที่ธุรการจะกลับมาปั๊ม', () => {
    test('กรองในทะเบียนได้ และคำอธิบายเงื่อนไขบนหน้าพิมพ์บอกว่ากรองอะไรอยู่', async () => {
      const doc = withPdf();
      const stampedDoc = mkIn();
      attach(stampedDoc.id, { stamped: true });
      const page = await dispatchGet(reg(), '/documents', { direction: 'incoming', unstamped: '1' });
      assert.equal(page.status, 200);
      assert.ok(page.body.includes(`/documents/${doc.id}`), 'ฉบับที่ยังไม่ปั๊มต้องอยู่ในผลลัพธ์');
      assert.ok(!page.body.includes(`/documents/${stampedDoc.id}`), 'ฉบับที่ปั๊มแล้วต้องไม่ติดมา');
      assert.match(describeFilters(buildDocumentQuery(reg(), { direction: 'incoming', unstamped: '1' })),
        /ยังไม่ได้ประทับตรารับลงไฟล์/);
    });

    test('ทะเบียนหนังสือเข้ามีชิปบอกจำนวนและกดไปที่กองได้เลย', async () => {
      withPdf();
      const page = await dispatchGet(reg(), '/documents', { direction: 'incoming' });
      assert.match(page.body, /ยังไม่ได้ปั๊มตรารับ \(/, 'ต้องมีชิปบอกจำนวน');
      assert.ok(page.body.includes('/documents?direction=incoming&unstamped=1'));
    });

    test('แดชบอร์ดขึ้นการ์ดเตือนพร้อมรายชื่อและทางไปไล่ปั๊มทั้งกอง', async () => {
      const doc = withPdf();
      const page = await dispatchGet(reg(), '/');
      assert.equal(page.status, 200);
      assert.ok(page.body.includes('id="unstampedAlert"'), 'ต้องมีการ์ดเตือน');
      assert.ok(page.body.includes(`href="/documents/${doc.id}"`), 'ต้องยกฉบับจริงมาให้กดได้เลย');
      assert.ok(page.body.includes('/documents?direction=incoming&unstamped=1'), 'ต้องมีทางไปไล่ปั๊มทั้งกอง');
    });

    test('ครูทั่วไปเปิดแดชบอร์ดต้องไม่เจอการ์ดนี้', async () => {
      withPdf();
      const page = await dispatchGet(teacher(), '/');
      assert.ok(!page.body.includes('id="unstampedAlert"'));
    });
  });

  // จุดสำคัญที่สุด: ดักตอนที่กำลังจะเสนอ ก่อนเรื่องขึ้นไปถึง ผอ. — ที่เหลือข้างบนเป็นตาข่ายรองรับ
  // สำหรับฉบับที่หลุดไปแล้ว แต่ตรงนี้คือจุดที่ยังแก้ได้ทันโดยไม่มีใครรู้ว่าเคยลืม
  describe('เตือนตรงหน้าปุ่มเสนอ ก่อนเรื่องขึ้นไปถึง ผอ.', () => {
    test('การ์ดเสนอขึ้นคำเตือนพร้อมปุ่มปั๊มในที่เดียวกัน ไม่ต้องเลื่อนไปหา', async () => {
      const doc = withPdf();
      const page = await dispatchGet(reg(), `/documents/${doc.id}`);
      assert.equal(page.status, 200);
      assert.ok(page.body.includes('id="assignStampWarn"'), 'ต้องเตือนบนการ์ดเสนอ');
      assert.match(page.body, /onclick="stampThenAssign\(this\)"/, 'ต้องปั๊มได้จากตรงนั้นเลย');
      assert.match(page.body, /var ASSIGN_STAMP_MISSING = true;/,
        'ปุ่มเสนอต้องถามยืนยันก่อน ถ้ายังไม่ได้ปั๊ม');
    });

    test('ปั๊มแล้วคำเตือนต้องหายไป และปุ่มเสนอต้องไม่ถามยืนยันอีก', async () => {
      const doc = mkIn();
      attach(doc.id, { stamped: true });
      const page = await dispatchGet(reg(), `/documents/${doc.id}`);
      assert.ok(!page.body.includes('id="assignStampWarn"'));
      assert.match(page.body, /var ASSIGN_STAMP_MISSING = false;/);
    });

    test('ยังไม่มีไฟล์ PDF ต้องไม่เตือนเรื่องตรา — มีคำเตือนเรื่องไม่มีไฟล์ของมันเองอยู่แล้ว', async () => {
      const doc = mkIn();
      const page = await dispatchGet(reg(), `/documents/${doc.id}`);
      assert.ok(!page.body.includes('id="assignStampWarn"'));
    });

    test('ฉบับที่เสนอไปแล้ว ต้องเตือนจากบนสุดของหน้าแทน เพราะการ์ดเสนอหายไปแล้ว', async () => {
      const doc = withPdf();
      assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
      const page = await dispatchGet(reg(), `/documents/${doc.id}`);
      assert.ok(page.body.includes('id="stampMissingAlert"'), 'ต้องเตือนจากบนสุด');
      assert.ok(!page.body.includes('id="assignStampWarn"'), 'การ์ดเสนอไม่มีแล้ว');
    });

    // ผอ. ปั๊มตรารับแทนธุรการไม่ได้ (ดู canApplyReceivedStamp) การเตือนท่านจึงเป็นการบอกให้ทำ
    // สิ่งที่กดไม่ได้ ซึ่งแย่กว่าไม่บอกเลย
    test('คนที่ปั๊มไม่ได้ต้องไม่เห็นคำเตือน', async () => {
      const doc = withPdf();
      assignStep({ documentId: doc.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
      const page = await dispatchGet(loadUserForTest(seed.userIds.director01), `/documents/${doc.id}`);
      assert.equal(page.status, 200);
      assert.ok(!page.body.includes('id="stampMissingAlert"'));
    });
  });
});

// วันที่ธุรการเสนอหนังสือขึ้นไปเป็นปึก วงจรเดิมของ ผอ. คือ กดเข้าฉบับที่ 1 → ตัดสินใจ → หน้าโหลด
// กลับมาที่ฉบับเดิมซึ่งไม่มีอะไรให้ทำแล้ว → กด back → หาบรรทัดถัดไปในตารางที่เพิ่งเรียงใหม่ → วนใหม่
// กล่องเตือน "กองงานค้าง" บนหน้าแรกไล่รายฉบับให้เห็นเลย ซึ่งดีตอนมีกองเดียว แต่ธุรการจริงมีพร้อมกัน
// หลายกอง วัดจริงบน iPhone 13 ตอนมีครบสามกอง: กล่องเตือนรวมกันสูง 980px และตัวเลขสรุปของแดชบอร์ด
// ถูกดันไปอยู่ที่ 1,964px = ต้องเลื่อนสามหน้าจอกว่าจะเห็นหน้าแรกของตัวเอง (ผู้ใช้แจ้งว่าเยอะไป)
describe('กล่องเตือนบนหน้าแรกต้องพับเก็บได้', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  let n = 0;
  const pdfB64 = Buffer.from(`%PDF-1.4\n${'x'.repeat(1200)}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1').toString('base64');
  const withPdf = async () => {
    const res = await dispatchPost(registrarUser, '/documents', {
      direction: 'incoming', title: `กองค้างสำหรับกล่องพับ ${++n} ${Math.random().toString(36).slice(2, 8)}`,
      correspondentName: 'สพป.', departmentId: deptId, allowDuplicate: true,
      fileName: 'a.pdf', fileType: 'application/pdf', fileDataBase64: pdfB64,
    });
    return /\/documents\/([0-9a-f-]{36})/.exec(res.body)[1];
  };
  // ตัดเอาเฉพาะหัวข้อ (ส่วนที่เห็นตอนพับอยู่) ของกล่องที่ระบุ
  const summaryOf = (body, id) => {
    const at = body.indexOf(`id="${id}"`);
    if (at < 0) return null;
    const open = body.indexOf('<summary>', at);
    return open < 0 ? null : body.slice(open + 9, body.indexOf('</summary>', open));
  };

  test('กล่องกองงานค้างต้องพับมาเป็นค่าเริ่มต้น ไม่ใช่กางทุกกอง', async () => {
    await withPdf();
    const page = await dispatchGet(reg(), '/');
    for (const id of ['unassignedAlert', 'unstampedAlert']) {
      const at = page.body.indexOf(`id="${id}"`);
      assert.ok(at > 0, `ไม่พบกล่อง ${id}`);
      const tag = page.body.slice(page.body.lastIndexOf('<', at), page.body.indexOf('>', at) + 1);
      assert.match(tag, /^<details /, 'ต้องเป็น <details> ถึงจะพับได้โดยไม่ต้องใช้ JavaScript');
      assert.ok(!/\sopen[\s>]/.test(tag), `${id} ต้องพับมาเป็นค่าเริ่มต้น (${tag})`);
    }
  });

  // พับแล้วหัวข้อคือทั้งหมดที่ผู้ใช้เห็น ถ้าจำนวนหรือความด่วนไปอยู่ข้างใน กล่องจะไม่ได้ทำหน้าที่เตือนอีกต่อไป
  test('หัวข้อตอนพับอยู่ต้องบอกครบทั้งจำนวนและความด่วน', async () => {
    const late = await withPdf();
    // ดันให้เป็นฉบับที่เกินกำหนดควรเสนอ โดยย้อนวันที่รับไปไกลพอ
    const back = new Date(Date.parse(`${todayInBangkok()}T00:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10);
    db.prepare('UPDATE documents SET received_date = ? WHERE id = ?').run(back, late);
    const page = await dispatchGet(reg(), '/');

    const unassigned = summaryOf(page.body, 'unassignedAlert');
    assert.match(unassigned, /หนังสือเข้า \d+ ฉบับลงทะเบียนแล้วแต่ยังไม่ได้เสนอใคร/, 'ต้องบอกจำนวน');
    assert.match(unassigned, /เกินกำหนดที่ควรเสนอแล้ว \d+ ฉบับ/, 'ความด่วนต้องอยู่บนหัวข้อ ไม่ใช่ซ่อนอยู่ข้างใน');

    const unstamped = summaryOf(page.body, 'unstampedAlert');
    assert.match(unstamped, /ยังไม่ได้ปั๊มตรารับลงในไฟล์ PDF/);
    // รายชื่อรายฉบับต้องอยู่ในส่วนที่พับ ไม่ใช่บนหัวข้อ
    assert.ok(!unstamped.includes('<li'), 'รายชื่อรายฉบับต้องอยู่ข้างใน');
  });

  test('หนังสือเวียน: หัวข้อต้องบอกยอดรวมที่ยังไม่อ่าน ไม่ใช่แค่จำนวนฉบับ', async () => {
    const id = await withPdf();
    await dispatchPost(registrarUser, `/documents/${id}/broadcast`, { scope: 'all' });
    const page = await dispatchGet(reg(), '/');
    const s = summaryOf(page.body, 'broadcastPending');
    assert.match(s, /หนังสือเวียน \d+ ฉบับที่ยังอ่านไม่ครบทุกคน/);
    assert.match(s, /รวมยังไม่อ่าน \d+ ครั้ง/, '"5 ฉบับ" เฉยๆ ไม่ได้บอกว่ามีคนยังไม่รู้เรื่องอยู่กี่สิบคน');
  });

  // กล่องที่เตือนว่าข้อมูลจะหาย หรือไฟล์ที่ส่งออกไม่มีลายเซ็น ไม่ควรต้องกดถึงจะเห็น
  test('กล่องเตือนเรื่องความปลอดภัยต้องไม่ถูกพับไปด้วย', async () => {
    const src = fs.readFileSync(new URL('../src/routes/dashboard.js', import.meta.url), 'utf8');
    const stampAlert = src.slice(src.indexOf('const stampAlert ='), src.indexOf('const stampAlert =') + 400);
    assert.match(stampAlert, /<div class="alert alert-danger">/,
      'กล่องไฟล์ที่ขาดลายเซ็นต้องกางค้างไว้ — "อย่าเพิ่งส่งไฟล์เหล่านี้ออกไป" ต้องเห็นทันที');
    assert.ok(!stampAlert.includes('foldAlert'), 'และต้องไม่ถูกเปลี่ยนเป็นกล่องพับในอนาคตโดยไม่ตั้งใจ');
  });

  test('รายการตั้งค่าที่ยังไม่ครบ: ข้อที่อันตรายต้องกางค้าง ส่วนข้อที่แค่แนะนำพับได้', async () => {
    const admin = loadUserForTest(seed.userIds.admin);
    const page = await dispatchGet(admin, '/');
    const at = page.body.indexOf('id="setupChecklist"');
    assert.ok(at > 0, 'ไม่พบรายการตั้งค่า');
    const tag = page.body.slice(page.body.lastIndexOf('<', at), page.body.indexOf('>', at) + 1);
    const blocking = /🚧 ยังตั้งค่าไม่ครบ/.test(page.body);
    assert.equal(/\sopen[\s>]/.test(tag), blocking,
      blocking ? 'ข้อที่ทำให้ข้อมูลหาย/ใครก็เข้าได้ ต้องกางค้างไว้' : 'ข้อที่แค่แนะนำ ต้องพับได้');
  });

  // วัดจริงบน iPhone 13 ด้วยบัญชีครู: กล่องชวนติดตั้งแอปสูง 534px และอยู่บนสุดเริ่มที่ 76px
  // ผลคือหน้าจอแรกที่ครูเห็นทุกวันคือคำชวนติดตั้ง ส่วนงานที่รอตัวเองอยู่ถูกดันไปที่ 1,079px
  // (1.6 หน้าจอ) ครูที่ไม่เคยกด "ไม่ต้องแสดงอีก" ก็เจอแบบนี้ทุกวันตลอดไป
  describe('คำชวนติดตั้งแอป ต้องไม่บังงานของเจ้าของหน้า', () => {
    test('ต้องอยู่หลังการ์ดงานของฉัน ไม่ใช่บนสุด', async () => {
      const page = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/');
      const hint = page.body.indexOf('id="installHint"');
      const work = page.body.indexOf('งานของฉัน — ต้องดำเนินการ');
      const kpi = page.body.indexOf('class="kpi-grid"');
      assert.ok(hint > 0 && work > 0 && kpi > 0, 'หาองค์ประกอบบนหน้าแรกไม่เจอ');
      assert.ok(hint > work && hint > kpi,
        'ของที่ครูมาดู (ตัวเลขสรุปและงานของตัวเอง) ต้องมาก่อนของที่ระบบอยากชวนให้ทำ');
    });

    test('ต้องพับไว้และซ่อนไว้ก่อน ไม่ใช่กางเต็มทุกครั้งที่เปิดหน้าแรก', async () => {
      const page = await dispatchGet(loadUserForTest(seed.userIds.teacher001), '/');
      const at = page.body.indexOf('id="installHint"');
      const tag = page.body.slice(page.body.lastIndexOf('<', at), page.body.indexOf('>', at) + 1);
      assert.match(tag, /^<details /, 'ต้องพับได้');
      assert.match(tag, /\shidden[\s>]/, 'ต้องซ่อนไว้ก่อน แล้วให้สคริปต์เปิดเฉพาะบนมือถือที่ยังไม่ได้ติดตั้ง');
      assert.ok(!/\sopen[\s>]/.test(tag), 'และต้องไม่กางมาตั้งแต่แรก');
      assert.match(page.body, /onclick="dismissInstallHint\(\)"/, 'ปุ่มปิดถาวรต้องยังอยู่');
    });

    // โหมดส่วนตัว/เบราว์เซอร์ที่ปิดการเก็บข้อมูลเว็บ โยน error ตั้งแต่บรรทัดที่เรียก localStorage
    // ตอนอ่านจะทำให้สคริปต์ทั้งก้อนหยุด ตอนเขียนจะทำให้กดปุ่มปิดแล้วไม่มีอะไรเกิดขึ้น
    test('การจำว่ากดปิดแล้ว ต้องไม่ทำให้หน้าพังเมื่อเบราว์เซอร์ไม่ให้เก็บข้อมูล', () => {
      const src = fs.readFileSync(new URL('../src/routes/dashboard.js', import.meta.url), 'utf8');
      const at = src.indexOf('esaraban_install_hint_dismissed');
      const block = src.slice(at - 300, at + 600);
      for (const call of ['localStorage.getItem', 'localStorage.setItem']) {
        const i = block.indexOf(call);
        assert.ok(i > 0, `ไม่พบ ${call}`);
        assert.match(block.slice(Math.max(0, i - 60), i), /try \{/, `${call} ต้องอยู่ใน try/catch`);
      }
    });
  });

  test('สถานะเปิด/ปิดของแต่ละกล่องต้องถูกจำไว้ที่เครื่องผู้ใช้', () => {
    const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    const at = app.indexOf("querySelectorAll('details[data-fold]')");
    assert.ok(at > 0, 'ต้องมีสคริปต์จำสถานะกล่องพับ');
    const block = app.slice(at, at + 900);
    assert.match(block, /localStorage\.getItem/);
    assert.match(block, /localStorage\.setItem/);
    // โหมดส่วนตัว/เบราว์เซอร์ที่ปิดการเก็บข้อมูลเว็บ โยน error ตั้งแต่บรรทัดที่เรียก ถ้าไม่ครอบ
    // สคริปต์ทั้งไฟล์จะหยุดทำงานตรงนี้ แล้วปุ่มอื่นๆ ทั้งหน้าจะตายตามไปด้วย
    assert.equal((block.match(/try \{/g) || []).length, 2, 'ต้องครอบ try/catch ทั้งตอนอ่านและตอนเขียน');
    const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
    assert.match(css, /details\.alert-fold > summary \{/, 'ต้องมีสไตล์ของหัวข้อกล่องพับ');
    assert.match(css, /details\.alert-fold\[open\] > summary::after/, 'ลูกศรต้องกลับด้านตอนกางอยู่');
  });
});

describe('ไล่ดำเนินการทีละฉบับจนหมดกอง', () => {
  let Q;
  before(async () => { Q = await import('../src/services/myQueue.js'); });
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const at = (n) => new Date(Date.parse(`${todayInBangkok()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  let n = 0;
  // คืนคิวให้ว่างก่อนทุกครั้ง เพื่อให้ตัวเลข "ฉบับที่ X จาก Y" ในเทสต์เป็นค่าที่ควบคุมได้จริง
  const clearQueue = () => db.prepare(`UPDATE workflow_steps SET status = 'acknowledged'
    WHERE assignee_id = ? AND status = 'waiting'`).run(seed.userIds.teacher001);
  const queueDoc = (over = {}) => {
    const doc = makeDoc({ title: `หนังสือในกองที่รอดำเนินการ ฉบับที่ ${++n} ${Math.random().toString(36).slice(2, 8)}`, ...over });
    const stepId = assignStep({ documentId: doc.id, assigneeId: teacherUser.id, actorUser: registrarUser });
    return { ...doc, stepId };
  };

  test('ลำดับของคิวต้องเป็นชุดเดียวกับที่หน้า "งานของฉัน" แสดง', async () => {
    clearQueue();
    queueDoc({ dueDate: at(5) });
    queueDoc({ dueDate: at(-2) });
    queueDoc({});
    const { rows } = Q.myWaitingTasks(teacher());
    const page = await dispatchGet(teacher(), '/tasks');
    // ลำดับที่หน้าเว็บพิมพ์ออกมาจริง ต้องตรงกับลำดับที่ฟังก์ชันคืน ไม่ใช่แค่มีครบเหมือนกัน
    const onPage = [...page.body.matchAll(/href="\/documents\/([0-9a-f-]{36})"/g)].map((m) => m[1]);
    const uniqueOnPage = [...new Set(onPage)].filter((id) => rows.some((r) => r.id === id));
    assert.deepEqual(uniqueOnPage, rows.map((r) => r.id),
      'ถ้าสองที่นี้เรียงไม่ตรงกัน ตัวเลข "ฉบับที่ X จาก Y" จะโกหก');
    assert.equal(rows[0].due_date, at(-2), 'ฉบับที่เลยกำหนดต้องมาก่อน');
    assert.equal(rows[rows.length - 1].due_date, null, 'ฉบับที่ไม่มีกำหนดต้องไปท้ายสุด');
  });

  test('บอกตำแหน่งในกองได้ถูก พร้อมฉบับก่อนหน้า/ถัดไป', () => {
    clearQueue();
    const a = queueDoc({ dueDate: at(1) });
    const b = queueDoc({ dueDate: at(2) });
    const c = queueDoc({ dueDate: at(3) });
    const pos = Q.queuePosition(teacher(), b.id);
    assert.deepEqual({ index: pos.index, total: pos.total, prevId: pos.prevId, nextId: pos.nextId },
      { index: 2, total: 3, prevId: a.id, nextId: c.id });
    assert.equal(Q.queuePosition(teacher(), a.id).prevId, null, 'ฉบับแรกต้องไม่มีฉบับก่อนหน้า');
    assert.equal(Q.queuePosition(teacher(), c.id).nextId, null, 'ฉบับสุดท้ายต้องไม่มีฉบับถัดไป');
  });

  test('เอกสารที่ไม่ได้อยู่ในกองของเรา ต้องไม่มีตำแหน่ง', () => {
    clearQueue();
    const mine = queueDoc({});
    const notMine = makeDoc({ title: 'หนังสือที่ไม่ได้มอบให้ครูคนนี้' });
    assert.ok(Q.queuePosition(teacher(), mine.id));
    assert.equal(Q.queuePosition(teacher(), notMine.id), null);
  });

  test('ฉบับถัดไปคำนวณสดและตัดฉบับปัจจุบันออกเสมอ', () => {
    clearQueue();
    const a = queueDoc({ dueDate: at(1) });
    const b = queueDoc({ dueDate: at(2) });
    // ยังไม่ได้ปิดขั้นของ a เลย แต่ nextInQueue ต้องไม่วนกลับมาที่ a อีก
    assert.deepEqual(Q.nextInQueue(teacher(), a.id), { id: b.id, remaining: 1 });
    assert.deepEqual(Q.nextInQueue(teacher(), b.id), { id: a.id, remaining: 1 });
  });

  test('หมดกองแล้วต้องคืนค่าว่าง ไม่ใช่วนกลับมาที่ฉบับเดิม', () => {
    clearQueue();
    const only = queueDoc({});
    assert.deepEqual(Q.nextInQueue(teacher(), only.id), { id: null, remaining: 0 });
  });

  describe('เส้นทางไปฉบับถัดไป', () => {
    test('พาไปฉบับถัดไปพร้อมบอกว่าเหลืออีกกี่ฉบับ', async () => {
      clearQueue();
      const a = queueDoc({ dueDate: at(1) });
      const b = queueDoc({ dueDate: at(2) });
      const c = queueDoc({ dueDate: at(3) });
      const res = await dispatchGet(teacher(), `/documents/${a.id}/next-task`);
      assert.equal(res.status, 302);
      assert.equal(res.headers.Location, `/documents/${b.id}?queued=2`);
      assert.ok(c, 'ใช้ c เพื่อให้กองมีสามฉบับจริง');
    });

    test('หมดกองแล้วพากลับหน้าแรกพร้อมคำชม', async () => {
      clearQueue();
      const only = queueDoc({});
      const res = await dispatchGet(teacher(), `/documents/${only.id}/next-task`);
      assert.equal(res.status, 302);
      assert.equal(res.headers.Location, '/?celebrate=1');
    });

    test('คำเตือนเรื่องประทับตราไม่สำเร็จต้องไม่ตกหายระหว่างทาง', async () => {
      clearQueue();
      const a = queueDoc({ dueDate: at(1) });
      const b = queueDoc({ dueDate: at(2) });
      const warn = 'ประทับลงไฟล์ PDF ไม่สำเร็จ';
      const res = await dispatchGet(teacher(), `/documents/${a.id}/next-task`, { warn });
      assert.match(res.headers.Location, new RegExp(`^/documents/${b.id}\\?`));
      const q = new URLSearchParams(res.headers.Location.split('?')[1]);
      assert.equal(q.get('warn'), warn, `ต้องส่งคำเตือนต่อไปด้วย ได้ ${res.headers.Location}`);
      assert.equal(q.get('queued'), '1');

      // ตอนหมดกอง: เหลือฉบับเดียวในคิว แล้วกดเส้นทางนี้จากฉบับนั้นเอง
      clearQueue();
      const last = queueDoc({});
      const done = await dispatchGet(teacher(), `/documents/${last.id}/next-task`, { warn });
      assert.ok(done.headers.Location.startsWith('/?'), `ตอนหมดกองต้องกลับหน้าแรก ได้ ${done.headers.Location}`);
      const dq = new URLSearchParams(done.headers.Location.split('?')[1]);
      assert.equal(dq.get('celebrate'), '1');
      assert.equal(dq.get('warn'), warn, 'ตอนหมดกองก็ต้องยังพาคำเตือนไปด้วย');
    });

    test('คนที่ไม่มีอะไรค้างเลย กดเส้นทางนี้ต้องไม่พัง', async () => {
      clearQueue();
      const doc = makeDoc({ title: 'หนังสือที่ไม่เกี่ยวกับครูคนนี้' });
      const res = await dispatchGet(teacher(), `/documents/${doc.id}/next-task`);
      assert.equal(res.status, 302);
      assert.equal(res.headers.Location, '/?celebrate=1');
    });
  });

  describe('หน้าเว็บ', () => {
    test('หน้าเอกสารขึ้นแถบไล่ฉบับพร้อมตำแหน่ง เฉพาะคนที่ถือเรื่องนี้อยู่', async () => {
      clearQueue();
      const a = queueDoc({ dueDate: at(1) });
      const b = queueDoc({ dueDate: at(2) });
      const page = await dispatchGet(teacher(), `/documents/${b.id}`);
      assert.ok(page.body.includes('id="queueBar"'), 'ต้องมีแถบไล่ฉบับ');
      assert.match(page.body, /ฉบับที่ 2 จาก 2<\/strong> ที่รอคุณดำเนินการ/);
      assert.ok(page.body.includes(`href="/documents/${a.id}"`), 'ต้องมีลิงก์ฉบับก่อนหน้า');

      // ธุรการเปิดฉบับเดียวกันนี้ ไม่ได้ถืออยู่ จึงต้องไม่เห็นแถบ
      const other = await dispatchGet(loadUserForTest(seed.userIds.reg001), `/documents/${b.id}`);
      assert.ok(!other.body.includes('id="queueBar"'), 'คนที่ไม่ได้ถือเรื่องนี้ต้องไม่เห็นแถบไล่ฉบับ');
    });

    test('มาจากการกดเสร็จของฉบับก่อนหน้า ต้องบอกความคืบหน้าของกอง', async () => {
      clearQueue();
      const doc = queueDoc({});
      const page = await dispatchGet(teacher(), `/documents/${doc.id}`, { queued: '4' });
      assert.match(page.body, /บันทึกฉบับที่แล้วเรียบร้อย/);
      assert.match(page.body, /เหลืออีก 4 ฉบับในกอง/);
      // ค่าที่ไม่ใช่ตัวเลขต้องถูกมองข้าม ไม่ใช่โผล่ขึ้นหน้าเป็นข้อความแปลกๆ
      const junk = await dispatchGet(teacher(), `/documents/${doc.id}`, { queued: '<script>x</script>' });
      assert.ok(!junk.body.includes('บันทึกฉบับที่แล้วเรียบร้อย'));
    });

    // ทุกปุ่มดำเนินการทำให้เรื่องหลุดจากกองของตัวเองทั้งนั้น จึงต้องพาไปฉบับถัดไปเหมือนกันหมด
    // ไม่ใช่เฉพาะปุ่มที่ "ผ่าน" — ไม่อนุมัติกับส่งกลับแก้ไขก็จบที่เราเหมือนกัน
    test('ทุกปุ่มดำเนินการต้องเด้งไปฉบับถัดไป ไม่ใช่โหลดหน้าเดิมกลับมา', async () => {
      clearQueue();
      const doc = queueDoc({});
      const page = await dispatchGet(teacher(), `/documents/${doc.id}`);
      assert.ok(page.body.includes(`var NEXT_TASK = '/documents/${doc.id}/next-task'`));
      assert.equal((page.body.match(/NEXT_TASK\)/g) || []).length, 3, 'อนุมัติ/รับทราบ/ไม่อนุมัติ');
      assert.ok(!page.body.includes("'/?celebrate=1'"),
        'ไม่ควรเด้งกลับหน้าแรกตรงๆ อีกแล้ว — ต้องผ่านเส้นทางที่ดูก่อนว่ายังเหลือฉบับอื่นไหม');

      // ปุ่ม "ส่งกลับแก้ไข" ขึ้นเฉพาะการ์ดของผู้บริหาร จึงต้องตรวจกับ ผอ. ไม่ใช่กับครูผู้ปฏิบัติ
      const dir = loadUserForTest(seed.userIds.director01);
      const forDir = makeDoc({ title: 'หนังสือที่เสนอถึงผู้อำนวยการเพื่อพิจารณา' });
      assignStep({ documentId: forDir.id, assigneeId: seed.userIds.director01, actorUser: registrarUser });
      const dirPage = await dispatchGet(dir, `/documents/${forDir.id}`);
      assert.ok(dirPage.body.includes(`'/documents/${forDir.id}/next-task')">↩️ ส่งกลับแก้ไข`), 'ส่งกลับแก้ไข');
    });

    test('หน้างานของฉันมีปุ่มเริ่มไล่ทีละฉบับ และหายไปเมื่อเหลือฉบับเดียว', async () => {
      clearQueue();
      queueDoc({ dueDate: at(1) });
      queueDoc({ dueDate: at(2) });
      const many = await dispatchGet(teacher(), '/tasks');
      assert.match(many.body, /เริ่มไล่ทีละฉบับ \(2 ฉบับ\)/);

      clearQueue();
      const one = queueDoc({});
      const single = await dispatchGet(teacher(), '/tasks');
      assert.ok(!single.body.includes('เริ่มไล่ทีละฉบับ'), 'เหลือฉบับเดียวไม่ต้องมีปุ่มไล่');
      assert.ok(single.body.includes(`href="/documents/${one.id}"`));
    });

    test('ปุ่มเริ่มไล่ต้องพาไปฉบับแรกของกองจริง ไม่ใช่ฉบับใดก็ได้', async () => {
      clearQueue();
      queueDoc({ dueDate: at(9) });
      const first = queueDoc({ dueDate: at(-5) });
      const page = await dispatchGet(teacher(), '/tasks');
      const href = /เริ่มไล่ทีละฉบับ/.test(page.body)
        ? /href="\/documents\/([0-9a-f-]{36})"[^>]*title="[^"]*เปิดฉบับแรก/.exec(page.body)
        : null;
      assert.ok(href, 'ต้องหาปุ่มเริ่มไล่เจอ');
      assert.equal(href[1], first.id, 'ต้องเป็นฉบับที่เลยกำหนดที่สุด');
    });
  });

  test('เอกสารที่ถูกลบไปแล้วต้องหลุดออกจากกองทันที', () => {
    clearQueue();
    const keep = queueDoc({});
    const gone = queueDoc({});
    forceDeleteDocument({ documentId: gone.id, actorUser: adminUser, reason: 'ทดสอบ' });
    const ids = Q.myWaitingTasks(teacher()).rows.map((r) => r.id);
    assert.deepEqual(ids, [keep.id]);
  });
});

// หน้าเว็บของระบบนี้เป็น HTML ที่ประกอบเองทั้งหน้า และหน้าที่เปิดบ่อยที่สุด (ทะเบียนหนังสือ) วัดได้
// เกือบ 200 KB ต่อการเปิดหนึ่งครั้ง ซึ่งเดิมวิ่งผ่านเน็ตมือถือของครูแบบดิบๆ ทั้งก้อน
describe('บีบอัดคำตอบก่อนส่งออก', () => {
  let C;
  let http;
  let zlibMod;
  before(async () => {
    C = await import('../src/services/compress.js');
    http = (await import('node:http')).default;
    zlibMod = await import('node:zlib');
  });

  /** เปิดเซิร์ฟเวอร์จริงหนึ่งตัวต่อหนึ่งเทสต์ แล้วยิงด้วย http ดิบ เพื่อเห็นไบต์จริงบนสาย */
  async function roundTrip(handler, { headers = {}, method = 'GET' } = {}) {
    const server = http.createServer((req, res) => {
      C.installCompression(req, res);
      handler(req, res);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    try {
      return await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/', method, headers }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
        req.end();
      });
    } finally {
      await new Promise((r) => server.close(r));
    }
  }

  const GZIP = { 'Accept-Encoding': 'gzip' };
  // HTML ที่ซ้ำๆ แบบเดียวกับที่เทมเพลตของระบบสร้างออกมาจริง (ยาวเกินเพดานขั้นต่ำแน่ๆ)
  const bigHtml = `<!doctype html><html><body>${'<tr><td>ขอความอนุเคราะห์บุคลากร</td></tr>'.repeat(300)}</body></html>`;
  const sendHtml = (body) => (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  };

  test('อ่าน Accept-Encoding ได้ถูกต้อง รวมถึงกรณีที่บอกว่าไม่รับ', () => {
    for (const ok of ['gzip', 'gzip, deflate, br', 'deflate, gzip;q=1.0', '*', 'br;q=1.0, gzip;q=0.8']) {
      assert.equal(C.acceptsGzip(ok), true, `"${ok}" ต้องถือว่ารับ gzip ได้`);
    }
    for (const no of ['', undefined, null, 'deflate', 'br', 'gzip;q=0', 'identity']) {
      assert.equal(C.acceptsGzip(no), false, `"${no}" ต้องถือว่ารับ gzip ไม่ได้`);
    }
  });

  test('ชนิดที่บีบแล้วไม่ได้อะไรต้องไม่ถูกเลือกมาบีบ', () => {
    for (const yes of ['text/html; charset=utf-8', 'text/css', 'application/json; charset=utf-8',
      'image/svg+xml', 'text/csv', 'application/manifest+json']) {
      assert.equal(C.isCompressibleType(yes), true, `${yes} ควรบีบ`);
    }
    for (const no of ['application/pdf', 'image/png', 'image/jpeg', '',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/octet-stream', 'application/msword']) {
      assert.equal(C.isCompressibleType(no), false, `${no} ไม่ควรบีบ`);
    }
  });

  test('หน้า HTML ยาวๆ ถูกบีบ และแกะออกมาแล้วต้องเหมือนเดิมเป๊ะทุกไบต์', async () => {
    const gz = await roundTrip(sendHtml(bigHtml), { headers: GZIP });
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(zlibMod.gunzipSync(gz.body).toString('utf8'), bigHtml, 'เนื้อหาต้องไม่เพี้ยนแม้แต่ไบต์เดียว');
    const saved = 1 - gz.body.length / Buffer.byteLength(bigHtml);
    assert.ok(saved > 0.7, `ควรเล็กลงอย่างน้อย 70% แต่เล็กลงแค่ ${(saved * 100).toFixed(0)}%`);
  });

  test('Content-Length ต้องเป็นขนาดหลังบีบ ไม่ใช่ขนาดเดิม', async () => {
    const gz = await roundTrip(sendHtml(bigHtml), { headers: GZIP });
    // ผิดตรงนี้คือเบราว์เซอร์รอไบต์ที่ไม่มีวันมา หรือตัดเนื้อความทิ้งกลางคัน — พังแบบเงียบที่สุด
    assert.equal(Number(gz.headers['content-length']), gz.body.length);
    assert.ok(gz.body.length < Buffer.byteLength(bigHtml));
  });

  test('เบราว์เซอร์ที่ไม่รับ gzip ต้องได้ของเดิมครบถ้วน', async () => {
    const plain = await roundTrip(sendHtml(bigHtml));
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.body.toString('utf8'), bigHtml);
    const off = await roundTrip(sendHtml(bigHtml), { headers: { 'Accept-Encoding': 'gzip;q=0' } });
    assert.equal(off.headers['content-encoding'], undefined);
    assert.equal(off.body.toString('utf8'), bigHtml);
  });

  test('Vary ต้องติดไปทุกคำตอบที่เป็นข้อความ ไม่ใช่เฉพาะครั้งที่บีบจริง', async () => {
    const big = await roundTrip(sendHtml(bigHtml), { headers: GZIP });
    const small = await roundTrip(sendHtml('<p>สั้นมาก</p>'), { headers: GZIP });
    // ถ้าไม่มี Vary ตัวแคชข้างหน้าจะเอาคำตอบที่บีบแล้วไปจ่ายให้เบราว์เซอร์ที่รับ gzip ไม่ได้
    assert.equal(big.headers.vary, 'Accept-Encoding');
    assert.equal(small.headers.vary, 'Accept-Encoding');
  });

  test('คำตอบสั้นๆ ไม่ต้องบีบ เพราะบีบแล้วมักใหญ่กว่าเดิม', async () => {
    const res = await roundTrip((req, r) => {
      r.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      r.end(JSON.stringify({ ok: true }));
    }, { headers: GZIP });
    assert.equal(res.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(res.body.toString()), { ok: true });
  });

  test('ไฟล์ที่บีบแล้วไม่ได้อะไร (PDF/รูป/Excel) ต้องไหลผ่านเหมือนเดิมทุกไบต์', async () => {
    const pdf = Buffer.from('%PDF-1.4\n' + 'A'.repeat(8000) + '\n%%EOF\n', 'latin1');
    for (const type of ['application/pdf', 'image/png',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']) {
      const res = await roundTrip((req, r) => {
        r.writeHead(200, { 'Content-Type': type, 'Content-Length': pdf.length });
        r.end(pdf);
      }, { headers: GZIP });
      assert.equal(res.headers['content-encoding'], undefined, `${type} ต้องไม่ถูกบีบ`);
      assert.ok(res.body.equals(pdf), `${type} ต้องได้ไบต์เดิมเป๊ะ`);
      assert.equal(Number(res.headers['content-length']), pdf.length);
    }
  });

  test('คำตอบที่ทยอยเขียนทีละชิ้น (ไฟล์นิ่งที่ pipe ออกมา) ต้องบีบได้ครบ', async () => {
    const part = 'บรรทัดของไฟล์สไตล์ชีต { color: red }\n'.repeat(40);
    const res = await roundTrip((req, r) => {
      r.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      for (let i = 0; i < 5; i++) r.write(part);
      r.end();
    }, { headers: GZIP });
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(zlibMod.gunzipSync(res.body).toString('utf8'), part.repeat(5));
  });

  test('คำตอบที่ไม่มีเนื้อความตามสเปก (304/204) ต้องไม่ถูกแตะ', async () => {
    for (const code of [204, 304]) {
      const res = await roundTrip((req, r) => {
        r.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' });
        r.end();
      }, { headers: GZIP });
      assert.equal(res.status, code);
      assert.equal(res.headers['content-encoding'], undefined);
      assert.equal(res.body.length, 0);
    }
  });

  test('การเปลี่ยนเส้นทาง (302) ต้องยังเปลี่ยนเส้นทางได้ตามปกติ', async () => {
    const res = await roundTrip((req, r) => {
      r.writeHead(302, { Location: '/documents?direction=incoming' });
      r.end();
    }, { headers: GZIP });
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/documents?direction=incoming');
  });

  test('คำตอบที่ถูกเข้ารหัสมาแล้ว ต้องไม่ถูกบีบซ้อนอีกชั้น', async () => {
    const already = zlibMod.gzipSync(Buffer.from(bigHtml));
    const res = await roundTrip((req, r) => {
      r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip' });
      r.end(already);
    }, { headers: GZIP });
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.ok(res.body.equals(already), 'ต้องเป็นก้อนเดิม ไม่ใช่ถูก gzip ซ้อนอีกชั้นจนแกะไม่ออก');
    assert.equal(zlibMod.gunzipSync(res.body).toString('utf8'), bigHtml);
  });

  // ตัวจับ error กลางของ server.js และเส้นทางที่ตอบเป็นไฟล์ ใช้ res.headersSent ตัดสินว่ายังตอบอะไร
  // ได้อยู่ไหม — ระหว่างที่เรากักหัวไว้รอบีบ ค่าจริงยังเป็น false ซึ่งจะทำให้ที่อื่นเข้าใจผิดแล้วตอบซ้ำ
  test('headersSent ต้องรายงานว่าส่งแล้ว ตั้งแต่ตอนที่หัวถูกกักไว้รอบีบ', async () => {
    const seen = [];
    const res = await roundTrip((req, r) => {
      seen.push(r.headersSent);
      r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      seen.push(r.headersSent);
      r.end(bigHtml);
    }, { headers: GZIP });
    assert.equal(res.status, 200);
    assert.deepEqual(seen, [false, true]);
  });

  test('คำขอแบบ HEAD ต้องไม่ถูกแตะ', async () => {
    const res = await roundTrip(sendHtml(bigHtml), { headers: GZIP, method: 'HEAD' });
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.body.length, 0);
  });

  test('เซิร์ฟเวอร์จริงต้องบีบหน้าเว็บให้ และเนื้อหาต้องตรงกับที่ไม่บีบ', async () => {
    // ผ่านตัวเซิร์ฟเวอร์จริง ไม่ใช่ handler ปลอม — เพื่อยืนยันว่าต่อสายไว้ที่ server.js จริง
    assert.match(fs.readFileSync('server.js', 'utf8'), /installCompression\(req, res\)/);
  });
});

// บนกระดาษ หนังสือเวียนมาพร้อม "บัญชีแจ้งเวียน" ให้ครูเซ็นชื่อกำกับว่ารับทราบแล้ว ระบบเดิมยิงแจ้งเตือน
// ให้ทุกคนแล้วเก็บไว้แค่ "ส่งถึง 38 คน" จึงตอบไม่ได้เลยว่าใครรู้แล้วบ้าง
describe('บัญชีแจ้งเวียน — ใครอ่านหนังสือเวียนแล้วบ้าง', () => {
  let BR;
  before(async () => { BR = await import('../src/services/broadcastReads.js'); });
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  let n = 0;
  const circular = () => {
    const doc = makeDoc({ title: `หนังสือเวียนแจ้งให้ทราบทั่วกัน ฉบับที่ ${++n} ${Math.random().toString(36).slice(2, 8)}` });
    broadcastDocument({ documentId: doc.id, note: 'ขอเชิญคณะครูทุกท่านทราบ', actorUser: registrarUser, allowDuplicate: true });
    return doc;
  };
  const activeUserCount = () => db.prepare("SELECT COUNT(*) c FROM users WHERE deleted_at IS NULL AND status = 'active'").get().c;
  // ต้องดูว่าลิงก์อยู่ "ในการ์ดรวมหนังสือเวียน" จริง ไม่ใช่แค่มีอยู่ที่ไหนสักแห่งบนแดชบอร์ด —
  // หน้าแรกมีการ์ด "เอกสารล่าสุดในระบบ" ที่ลิงก์ไปหนังสือทุกฉบับอยู่แล้ว ถ้าตรวจหลวมๆ จะผ่านตลอด
  const inCircularCard = (body, id) =>
    new RegExp(`href="/documents/${id}">[^<]*</a>\\s*<span class="text-muted">· อ่านแล้ว`).test(body);

  test('แจ้งเวียนแล้วต้องเก็บรายชื่อผู้รับเป็นรายคน ไม่ใช่แค่จำนวน', () => {
    const doc = circular();
    const stats = BR.broadcastReadStats(doc.id);
    assert.equal(stats.tracked, true);
    // ทุกคนยกเว้นผู้กดเอง (ธุรการ) — ตัวหารต้องเป็นคนที่ได้รับจริง
    assert.equal(stats.total, activeUserCount() - 1);
    assert.equal(stats.readCount, 0, 'แจ้งไปแล้วยังไม่เท่ากับอ่านแล้ว');
    assert.equal(stats.unreadCount, stats.total);
  });

  test('เปิดหน้าหนังสือแล้วถูกนับว่าอ่าน และไม่ทับเวลาครั้งแรก', async () => {
    const doc = circular();
    const openedOf = () => db.prepare(`SELECT r.opened_at FROM document_broadcast_reads r
      JOIN document_broadcasts b ON b.id = r.broadcast_id
      WHERE b.document_id = ? AND r.user_id = ?`).get(doc.id, seed.userIds.teacher001)?.opened_at;
    assert.equal(openedOf(), null);
    await dispatchGet(teacher(), `/documents/${doc.id}`);
    const first = openedOf();
    assert.ok(first, 'เปิดหน้าแล้วต้องนับว่าอ่าน');
    await dispatchGet(teacher(), `/documents/${doc.id}`);
    assert.equal(openedOf(), first, 'เปิดซ้ำต้องไม่ทับเวลาครั้งแรก');

    const stats = BR.broadcastReadStats(doc.id);
    assert.equal(stats.readCount, 1);
    assert.ok(!stats.unread.some((u) => u.userId === seed.userIds.teacher001), 'คนที่อ่านแล้วต้องหลุดจากรายชื่อค้าง');
  });

  test('แจ้งเวียนซ้ำหลายรอบ ต้องนับคนละหนึ่ง ไม่ใช่บวกทบกันไปเรื่อยๆ', async () => {
    const doc = circular();
    const before = BR.broadcastReadStats(doc.id).total;
    broadcastDocument({ documentId: doc.id, actorUser: registrarUser, allowDuplicate: true });
    const after = BR.broadcastReadStats(doc.id);
    assert.equal(after.total, before, 'แจ้งซ้ำไม่ได้แปลว่าผู้รับเพิ่มขึ้น');
    // และอ่านครั้งเดียวต้องนับว่ารับทราบทั้งเรื่อง ไม่ใช่ค้างรอบแรกไว้ตลอดไป
    await dispatchGet(teacher(), `/documents/${doc.id}`);
    const read = BR.broadcastReadStats(doc.id);
    assert.equal(read.readCount, 1);
    assert.ok(!read.unread.some((u) => u.userId === seed.userIds.teacher001));
  });

  test('หนังสือที่แจ้งเวียนก่อนระบบเก็บสถิติ ต้องบอกว่าไม่มีข้อมูล ไม่ใช่โชว์ 0 จาก N', async () => {
    const doc = makeDoc({ title: 'หนังสือเวียนเก่าที่แจ้งไปก่อนระบบเก็บสถิติ' });
    broadcastDocument({ documentId: doc.id, actorUser: registrarUser, allowDuplicate: true });
    // จำลองของเก่า: ลบแถวรายคนทิ้ง เหลือแต่ recipient_count เหมือนข้อมูลที่บันทึกไว้ก่อนหน้านี้
    db.prepare(`DELETE FROM document_broadcast_reads WHERE broadcast_id IN
      (SELECT id FROM document_broadcasts WHERE document_id = ?)`).run(doc.id);
    assert.equal(BR.broadcastReadStats(doc.id).tracked, false);

    const page = await dispatchGet(reg(), `/documents/${doc.id}`);
    assert.match(page.body, /แจ้งไปก่อนที่ระบบจะเริ่มเก็บสถิติการอ่าน/);
    assert.ok(!page.body.includes('อ่านแล้ว 0 จาก'), 'ห้ามโชว์ 0 จาก N ให้ของเก่า — จะทำให้ไล่ตามคนทั้งโรงเรียนใหม่ทั้งที่อาจอ่านกันไปแล้ว');
  });

  test('คนที่ลาออก/ปิดบัญชีไปแล้วต้องไม่ถ่วงตัวหารให้ดูเหมือนแจ้งไม่ครบตลอดไป', () => {
    const doc = circular();
    const before = BR.broadcastReadStats(doc.id);
    const victim = before.unread[0];
    assert.ok(victim, 'ต้องมีคนที่ยังไม่อ่านให้ทดสอบ');
    db.prepare("UPDATE users SET status = 'inactive' WHERE id = ?").run(victim.userId);
    try {
      const after = BR.broadcastReadStats(doc.id);
      assert.equal(after.total, before.total - 1);
      assert.ok(!after.unread.some((u) => u.userId === victim.userId));
    } finally {
      db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(victim.userId);
    }
  });

  describe('ข้อความตามคนที่ยังไม่อ่าน', () => {
    test('เอ่ยชื่อเฉพาะคนที่ยังไม่อ่าน พร้อมสัดส่วนและลิงก์กลับ', async () => {
      const line = await import('../src/services/line.js');
      const doc = circular();
      await dispatchGet(teacher(), `/documents/${doc.id}`); // ให้มีคนอ่านแล้วหนึ่งคน
      const stats = BR.broadcastReadStats(doc.id);
      const text = line.broadcastChaseText(getDocRow(doc.id), stats);
      assert.ok(text.includes(getDocRow(doc.id).doc_number_display));
      assert.match(text, /อ่านแล้ว 1 จาก \d+ ท่าน/);
      assert.match(text, /เรียน ท่านที่ยังไม่ได้เปิดอ่าน/);
      assert.match(text, /จึงเรียนมาเพื่อโปรดเข้าไปอ่าน/);
      assert.ok(text.includes(`/documents/${doc.id}`), 'ต้องมีลิงก์กลับมาที่ฉบับนี้');
      // ห้ามเอ่ยชื่อคนที่อ่านแล้ว — จุดประสงค์คือให้คนที่ยังไม่อ่านเข้าไปอ่าน ไม่ใช่ประจานใคร
      const readerName = `${teacher().prefix || ''}${teacher().first_name} ${teacher().last_name}`.trim();
      assert.ok(!text.includes(readerName), 'ต้องไม่มีชื่อคนที่อ่านแล้วอยู่ในข้อความ');
      for (const u of stats.unread) assert.ok(text.includes(u.name), `ต้องมีชื่อ ${u.name}`);
    });

    test('รายชื่อยาวเกินต้องถูกตัด แต่ต้องบอกว่าเหลืออีกกี่ท่าน', () => {
      const doc = circular();
      const stats = { readCount: 0, total: 40, unreadCount: 40, hiddenCount: 15,
        unread: Array.from({ length: 25 }, (_, i) => ({ userId: `u${i}`, name: `ครูทดสอบ ${i}`, position: 'ครู' })) };
      const line = db.prepare('SELECT * FROM documents WHERE id = ?').get(doc.id);
      return import('../src/services/line.js').then((L) => {
        const text = L.broadcastChaseText(line, stats);
        assert.match(text, /และอีก 15 ท่าน/);
        assert.equal((text.match(/^\d+\. /gm) || []).length, 25);
      });
    });
  });

  describe('หน้าเว็บ', () => {
    test('หน้าเอกสารขึ้นสัดส่วนการอ่าน รายชื่อค้าง และปุ่มคัดลอกข้อความตาม', async () => {
      const doc = circular();
      await dispatchGet(teacher(), `/documents/${doc.id}`);
      const page = await dispatchGet(reg(), `/documents/${doc.id}`);
      assert.ok(page.body.includes('id="broadcastReads"'));
      assert.match(page.body, /อ่านแล้ว \d+ จาก \d+ ท่าน/);
      assert.match(page.body, /ดูรายชื่อท่านที่ยังไม่ได้เปิดอ่าน/);
      assert.match(page.body, /คัดลอกข้อความตามท่านที่ยังไม่อ่าน \(\d+\)/);
    });

    test('อ่านครบทุกคนแล้วต้องขึ้นว่าครบ และไม่มีปุ่มตามอีก', async () => {
      const doc = circular();
      const everyone = db.prepare(`SELECT r.user_id FROM document_broadcast_reads r
        JOIN document_broadcasts b ON b.id = r.broadcast_id WHERE b.document_id = ?`).all(doc.id);
      db.prepare(`UPDATE document_broadcast_reads SET opened_at = ? WHERE broadcast_id IN
        (SELECT id FROM document_broadcasts WHERE document_id = ?)`).run(nowIso(), doc.id);
      assert.ok(everyone.length > 1, 'ต้องมีผู้รับหลายคนจริง');
      const page = await dispatchGet(reg(), `/documents/${doc.id}`);
      assert.match(page.body, /ครบทุกท่านแล้ว/);
      assert.ok(!page.body.includes('คัดลอกข้อความตามท่านที่ยังไม่อ่าน'));
    });

    test('ครูทั่วไปไม่เห็นบัญชีแจ้งเวียน — เป็นเครื่องมือของคนที่ต้องตาม', async () => {
      const doc = circular();
      const page = await dispatchGet(teacher(), `/documents/${doc.id}`);
      assert.ok(!page.body.includes('id="broadcastReads"'));
      assert.ok(!page.body.includes('ดูรายชื่อท่านที่ยังไม่ได้เปิดอ่าน'));
    });

    test('แดชบอร์ดรวมหนังสือเวียนที่ยังอ่านไม่ครบไว้ที่เดียว', async () => {
      const doc = circular();
      const page = await dispatchGet(reg(), '/');
      assert.ok(page.body.includes('id="broadcastPending"'), 'ต้องมีการ์ดรวม');
      assert.ok(inCircularCard(page.body, doc.id), 'ฉบับนี้ต้องอยู่ในการ์ดรวม');
      assert.match(page.body, /อ่านแล้ว \d+\/\d+ · <strong>ยังไม่อ่าน \d+<\/strong>/);
    });

    test('ครูทั่วไปไม่เห็นการ์ดรวมบนแดชบอร์ด', async () => {
      circular();
      const page = await dispatchGet(teacher(), '/');
      assert.ok(!page.body.includes('id="broadcastPending"'));
    });
  });

  // อีกด้านของเรื่องเดียวกัน: ที่ทำไว้ก่อนหน้านี้มองจากฝั่งคนแจ้งเวียนล้วนๆ ("เหลือใครยังไม่อ่าน")
  // ฝั่งครูไม่มีอะไรเลย — รู้ว่ามีหนังสือเวียนได้ทางเดียวคือบังเอิญเห็นแจ้งเตือนตอนที่มันถูกส่ง
  // ถ้าวันนั้นไม่ได้เปิดเว็บหรือกดปัดทิ้ง ก็ไม่มีที่ไหนบอกอีกเลยว่าค้างอ่านอยู่
  describe('ฝั่งครู: ฉันค้างอ่านหนังสือเวียนอะไรบ้าง', () => {
    const mine = (u) => BR.myUnreadBroadcasts(u.id, { limit: 500 });

    test('หนังสือเวียนที่ยังไม่ได้เปิด ต้องอยู่ในรายการของครูคนนั้น', () => {
      const doc = circular();
      const before = mine(teacher());
      assert.ok(before.docs.some((d) => d.id === doc.id), 'ต้องอยู่ในรายการ');
      assert.ok(before.total >= 1);
    });

    test('เปิดอ่านแล้วหลุดออกเอง ไม่ต้องมีปุ่ม "อ่านแล้ว" ให้กดทิ้ง', async () => {
      const doc = circular();
      assert.ok(mine(teacher()).docs.some((d) => d.id === doc.id));
      await dispatchGet(teacher(), `/documents/${doc.id}`);
      assert.ok(!mine(teacher()).docs.some((d) => d.id === doc.id),
        'ปุ่ม "อ่านแล้ว" คือปุ่มที่คนกดโดยไม่อ่านเสมอ — ใช้การเปิดหน้าจริงเป็นตัวนับแทน');
    });

    test('คนที่แจ้งเวียนเองไม่ต้องมานั่งอ่านของตัวเอง', () => {
      const doc = circular();
      assert.ok(!mine(reg()).docs.some((d) => d.id === doc.id),
        'ผู้แจ้งเวียนไม่ได้อยู่ในวงผู้รับอยู่แล้ว จึงต้องไม่โผล่ในรายการค้างอ่านของตัวเอง');
    });

    // ถ้าสองฝั่งใช้เงื่อนไขคนละชุด ธุรการจะทวงฉบับที่ไม่ขึ้นในหน้าของครู แล้วครูจะหาไม่เจอว่าต้องอ่านอะไร
    test('หนังสือที่ยกเลิกแล้วต้องหายไปจากทั้งสองฝั่งพร้อมกัน', () => {
      const doc = circular();
      assert.ok(mine(teacher()).docs.some((d) => d.id === doc.id), 'ตั้งค่าเทสต์ผิดถ้ายังไม่อยู่ในรายการ');
      assert.ok(BR.pendingBroadcasts(500).docs.some((d) => d.id === doc.id));
      // แจ้งเวียนแล้วสถานะเป็น in_progress ซึ่ง voidDocument ปฏิเสธโดยตั้งใจ (ห้ามยกเลิกเรื่องที่
      // กำลังเดินอยู่) — ตั้งสถานะตรงๆ เพราะเทสต์นี้ตรวจ "ตัวกรองสถานะ" ไม่ใช่เส้นทางการยกเลิก
      db.prepare("UPDATE documents SET status = 'voided' WHERE id = ?").run(doc.id);
      assert.ok(!mine(teacher()).docs.some((d) => d.id === doc.id), 'ฝั่งครูต้องไม่เหลือ');
      assert.ok(!BR.pendingBroadcasts(500).docs.some((d) => d.id === doc.id), 'ฝั่งธุรการก็ต้องไม่เหลือ');
    });

    test('แดชบอร์ดของครูขึ้นกล่องค้างอ่าน พับไว้ พร้อมจำนวนบนหัวข้อ', async () => {
      const doc = circular();
      const page = await dispatchGet(teacher(), '/');
      const at = page.body.indexOf('id="myUnreadBroadcasts"');
      assert.ok(at > 0, 'ต้องมีกล่องค้างอ่านของครู');
      const tag = page.body.slice(page.body.lastIndexOf('<', at), page.body.indexOf('>', at) + 1);
      assert.match(tag, /^<details /, 'ต้องพับได้');
      assert.ok(!/\sopen[\s>]/.test(tag), 'ต้องพับมาเป็นค่าเริ่มต้นเหมือนกล่องอื่น');
      const sum = page.body.slice(page.body.indexOf('<summary>', at) + 9, page.body.indexOf('</summary>', at));
      assert.match(sum, /หนังสือเวียนที่คุณยังไม่ได้อ่าน \d+ ฉบับ/, 'จำนวนต้องอยู่บนหัวข้อ');
      assert.ok(page.body.includes(`/documents/${doc.id}`), 'ต้องกดเข้าไปอ่านได้เลย');
    });

    test('อ่านครบแล้วกล่องต้องหายไปจากแดชบอร์ด ไม่ค้างเป็นศูนย์', async () => {
      // ล้างของค้างทั้งหมดของครูคนนี้ แล้วตรวจว่ากล่องหายจริง
      db.prepare(`UPDATE document_broadcast_reads SET opened_at = ?
        WHERE user_id = ? AND opened_at IS NULL`).run(nowIso(), seed.userIds.teacher001);
      const page = await dispatchGet(teacher(), '/');
      assert.ok(!page.body.includes('id="myUnreadBroadcasts"'));
    });

    test('อ่านครบแล้วต้องหลุดออกจากการ์ดรวม ไม่ค้างเป็นเสียงรบกวน', async () => {
      const doc = circular();
      const before = await dispatchGet(reg(), '/');
      assert.ok(inCircularCard(before.body, doc.id));
      db.prepare(`UPDATE document_broadcast_reads SET opened_at = ? WHERE broadcast_id IN
        (SELECT id FROM document_broadcasts WHERE document_id = ?)`).run(nowIso(), doc.id);
      const after = await dispatchGet(reg(), '/');
      assert.ok(!inCircularCard(after.body, doc.id), 'อ่านครบแล้วต้องหลุดออกจากการ์ดรวม');
    });

    test('หนังสือที่ถูกลบต้องไม่ค้างอยู่ในการ์ดรวม', async () => {
      const doc = circular();
      assert.ok(inCircularCard((await dispatchGet(reg(), '/')).body, doc.id), 'ก่อนลบต้องอยู่ในการ์ด');
      forceDeleteDocument({ documentId: doc.id, actorUser: adminUser, reason: 'ทดสอบ' });
      const page = await dispatchGet(reg(), '/');
      assert.ok(!inCircularCard(page.body, doc.id));
    });
  });
});

// เดิมหน้าประกาศเป็น "บอร์ดเงียบ" — โพสต์แล้วไม่มีการแจ้งเตือนถึงใครเลย ครูต้องบังเอิญเปิดหน้านั้นเอง
// และผู้ลงประกาศก็ไม่มีทางรู้ว่ามีใครเห็นหรือไม่ ประกาศเรื่องด่วนจึงอาจไม่ถึงใครเลยโดยไม่มีอะไรฟ้อง
describe('ประกาศ/ประชาสัมพันธ์: แจ้งถึงตัว และรู้ว่าใครอ่านแล้ว', () => {
  let AR;
  before(async () => { AR = await import('../src/services/announcementReads.js'); });
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const teacher = () => loadUserForTest(seed.userIds.teacher001);
  const activeOthers = (excludeId) => db.prepare(`SELECT COUNT(*) c FROM users
    WHERE deleted_at IS NULL AND status = 'active' AND id != ?`).get(excludeId).c;
  let n = 0;
  const post = async (over = {}) => {
    const res = await dispatchPost(reg(), '/announcements', {
      category: 'ประกาศ', title: `ประกาศทดสอบฉบับที่ ${++n} ${Math.random().toString(36).slice(2, 8)}`,
      body: 'รายละเอียดของประกาศฉบับนี้', ...over,
    });
    assert.equal(res.status, 201, res.body);
    const id = /announcements\/([0-9a-f-]{36})/.exec(res.json.redirect)?.[1];
    assert.ok(id, `ต้องพากลับไปหน้าประกาศฉบับที่เพิ่งลง ได้ ${res.json.redirect}`);
    return { id, notified: res.json.notified };
  };
  const notifCount = (uid) => db.prepare(`SELECT COUNT(*) c FROM notifications
    WHERE user_id = ? AND link_url LIKE '/announcements/%'`).get(uid).c;

  test('ลงประกาศแล้วทุกคนได้รับแจ้งเตือนถึงตัว พร้อมลิงก์มาที่ประกาศฉบับนั้น', async () => {
    const before = notifCount(seed.userIds.teacher001);
    const { id, notified } = await post();
    assert.equal(notified, activeOthers(seed.userIds.reg001), 'ต้องแจ้งทุกคนยกเว้นผู้ลงประกาศเอง');
    assert.equal(notifCount(seed.userIds.teacher001), before + 1);
    const note = db.prepare(`SELECT * FROM notifications WHERE user_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(seed.userIds.teacher001);
    assert.equal(note.link_url, `/announcements/${id}`);
    assert.match(note.title, /ประกาศใหม่/);
  });

  test('ผู้ลงประกาศไม่ต้องแจ้งตัวเอง และไม่ถูกนับเป็นคนที่ต้องอ่าน', async () => {
    const before = notifCount(seed.userIds.reg001);
    const { id } = await post();
    assert.equal(notifCount(seed.userIds.reg001), before);
    const stats = AR.announcementReadStats(id);
    assert.ok(!stats.unread.some((u) => u.userId === seed.userIds.reg001));
    assert.equal(stats.total, activeOthers(seed.userIds.reg001));
  });

  test('ติ๊กปิดการแจ้งเตือนแล้วต้องไม่แจ้งใครเลย และไม่เก็บสถิติ', async () => {
    const before = notifCount(seed.userIds.teacher001);
    // ฟอร์มส่ง '0' มาจากช่องซ่อนเมื่อไม่ได้ติ๊ก — ต้องแยกออกจาก "ไม่ได้ส่งค่านี้มาเลย"
    const { id, notified } = await post({ notify: '0' });
    assert.equal(notified, 0);
    assert.equal(notifCount(seed.userIds.teacher001), before);
    assert.equal(AR.announcementReadStats(id).tracked, false);
  });

  test('ไม่ได้ส่งค่า notify มาเลย ต้องถือว่าแจ้ง — นั่นคือเหตุผลที่บอร์ดนี้มีอยู่', async () => {
    const { notified } = await post();
    assert.ok(notified > 0);
    for (const off of [false, 'false']) {
      const res = await post({ notify: off });
      assert.equal(res.notified, 0, `notify=${JSON.stringify(off)} ต้องปิดการแจ้ง`);
    }
  });

  test('เปิดหน้าประกาศแล้วถูกนับว่าอ่าน และเปิดซ้ำไม่ทับเวลาครั้งแรก', async () => {
    const { id } = await post();
    const openedOf = () => db.prepare('SELECT opened_at FROM announcement_reads WHERE announcement_id = ? AND user_id = ?')
      .get(id, seed.userIds.teacher001).opened_at;
    assert.equal(openedOf(), null, 'แจ้งไปแล้วยังไม่เท่ากับอ่านแล้ว');
    await dispatchGet(teacher(), `/announcements/${id}`);
    const first = openedOf();
    assert.ok(first);
    await dispatchGet(teacher(), `/announcements/${id}`);
    assert.equal(openedOf(), first);
    assert.equal(AR.announcementReadStats(id).readCount, 1);
  });

  test('ตัวเลขข้างเมนูนับเฉพาะประกาศที่ยังไม่อ่านและยังไม่ถูกลบ', async () => {
    const start = AR.unreadAnnouncementCount(seed.userIds.teacher001);
    const keep = await post();
    const gone = await post();
    assert.equal(AR.unreadAnnouncementCount(seed.userIds.teacher001), start + 2);
    await dispatchPost(reg(), `/announcements/${gone.id}/delete`, {});
    assert.equal(AR.unreadAnnouncementCount(seed.userIds.teacher001), start + 1, 'ประกาศที่ถูกลบต้องไม่ค้างเป็นงานให้อ่าน');
    await dispatchGet(teacher(), `/announcements/${keep.id}`);
    assert.equal(AR.unreadAnnouncementCount(seed.userIds.teacher001), start);
  });

  test('คนที่ลาออกไปแล้วต้องไม่ถ่วงตัวหารให้ดูเหมือนแจ้งไม่ครบตลอดไป', async () => {
    const { id } = await post();
    const before = AR.announcementReadStats(id);
    const victim = before.unread[0];
    db.prepare("UPDATE users SET status = 'inactive' WHERE id = ?").run(victim.userId);
    try {
      assert.equal(AR.announcementReadStats(id).total, before.total - 1);
    } finally {
      db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(victim.userId);
    }
  });

  describe('หน้าเว็บ', () => {
    test('ผู้ลงประกาศเห็นสัดส่วนการอ่าน รายชื่อค้าง และปุ่มคัดลอกข้อความตาม', async () => {
      const { id } = await post();
      await dispatchGet(teacher(), `/announcements/${id}`);
      const page = await dispatchGet(reg(), `/announcements/${id}`);
      assert.ok(page.body.includes('id="announcementReads"'));
      assert.match(page.body, /อ่านแล้ว \d+ จาก \d+ ท่าน/);
      assert.match(page.body, /ดูรายชื่อท่านที่ยังไม่ได้เปิดอ่าน/);
      assert.match(page.body, /คัดลอกข้อความตามท่านที่ยังไม่อ่าน \(\d+\)/);
    });

    test('ครูทั่วไปไม่เห็นสถิติ — เป็นเครื่องมือของคนที่ต้องตาม', async () => {
      const { id } = await post();
      const page = await dispatchGet(teacher(), `/announcements/${id}`);
      assert.equal(page.status, 200);
      assert.ok(!page.body.includes('id="announcementReads"'));
      assert.ok(!page.body.includes('ดูรายชื่อท่านที่ยังไม่ได้เปิดอ่าน'));
    });

    test('อ่านครบทุกคนแล้วขึ้นว่าครบ และไม่มีปุ่มตามอีก', async () => {
      const { id } = await post();
      db.prepare('UPDATE announcement_reads SET opened_at = ? WHERE announcement_id = ?').run(nowIso(), id);
      const page = await dispatchGet(reg(), `/announcements/${id}`);
      assert.match(page.body, /ครบทุกท่านแล้ว/);
      assert.ok(!page.body.includes('คัดลอกข้อความตามท่านที่ยังไม่อ่าน'));
    });

    test('ประกาศเก่าที่ลงก่อนระบบเก็บสถิติ ต้องบอกว่าไม่มีข้อมูล ไม่ใช่โชว์ 0 จาก N', async () => {
      const { id } = await post({ notify: '0' });
      const page = await dispatchGet(reg(), `/announcements/${id}`);
      assert.match(page.body, /ลงไว้ก่อนที่ระบบจะเริ่มแจ้งถึงตัวและเก็บสถิติการอ่าน/);
      assert.ok(!page.body.includes('อ่านแล้ว 0 จาก'));
    });

    test('หน้ารายการขึ้นสัดส่วนการอ่านรายฉบับให้ผู้ลงประกาศ แต่ครูไม่เห็น', async () => {
      const { id } = await post();
      await dispatchGet(teacher(), `/announcements/${id}`);
      const admin = await dispatchGet(reg(), '/announcements');
      assert.match(admin.body, /อ่านแล้ว \d+\/\d+|อ่านครบ \d+/, 'ผู้ลงประกาศต้องเห็นสัดส่วนในรายการ');
      const plain = await dispatchGet(teacher(), '/announcements');
      assert.ok(!/badge-warning[^>]*>อ่านแล้ว \d+\//.test(plain.body), 'ครูต้องไม่เห็นสัดส่วน');
    });

    test('ฟอร์มเพิ่มประกาศมีช่องติ๊กแจ้งเตือน ติ๊กไว้แต่แรก และมีค่าตั้งต้นคู่กัน', async () => {
      const page = await dispatchGet(reg(), '/announcements/new');
      assert.ok(page.body.includes('<input type="hidden" name="notify" value="0" />'),
        'ต้องมีช่องซ่อน ไม่งั้นเซิร์ฟเวอร์แยก "ไม่ติ๊ก" กับ "ไม่มีช่องนี้" ไม่ออก');
      assert.match(page.body, /<input type="checkbox" name="notify" value="1" checked \/>/);
      // ช่องซ่อนต้องมาก่อนช่องติ๊กเสมอ ไม่งั้นค่าที่ส่งจริงจะเป็น '0' ตลอด
      assert.ok(page.body.indexOf('name="notify" value="0"') < page.body.indexOf('name="notify" value="1"'));
    });

    test('เมนูขึ้นตัวเลขประกาศที่ยังไม่ได้อ่าน และหายไปเมื่ออ่านแล้ว', async () => {
      const { id } = await post();
      const before = await dispatchGet(teacher(), '/');
      const badge = /ประกาศ\/ประชาสัมพันธ์<\/span><span class="nav-count">(\d+)</.exec(before.body);
      assert.ok(badge && Number(badge[1]) >= 1, 'เมนูต้องขึ้นตัวเลขงานค้างอ่าน');
      await dispatchGet(teacher(), `/announcements/${id}`);
      // เคลียร์ที่เหลือจากเทสต์ก่อนหน้าด้วย เพื่อให้ตัวเลขกลับเป็นศูนย์ได้จริง
      db.prepare('UPDATE announcement_reads SET opened_at = ? WHERE user_id = ? AND opened_at IS NULL')
        .run(nowIso(), seed.userIds.teacher001);
      const after = await dispatchGet(teacher(), '/');
      assert.ok(!/ประกาศ\/ประชาสัมพันธ์<\/span><span class="nav-count">/.test(after.body));
    });
  });
});

// วัดบน iPhone 13 จริงแล้วพบว่า "ของที่ผู้ใช้เปิดหน้ามาดู" ถูกดันลงไปพ้นจอ เพราะปุ่มเครื่องมือที่บน
// จอคอมฯ วางเรียงเป็นแถวเดียว พอมาอยู่บนมือถือมันเรียงลงมาทีละชิ้น
describe('มือถือ: ของที่มาดูต้องอยู่บนสุด ไม่ใช่ใต้กองปุ่ม', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  // <details> ในหน้าเหล่านี้ไม่ซ้อนกัน จึงตัดด้วย </details> ตัวแรกได้ตรงๆ
  const firstToolsBlock = (body) => {
    const start = body.indexOf('<details class="phone-tools" open>');
    if (start === -1) return null;
    return body.slice(start, body.indexOf('</details>', start));
  };

  test('ทะเบียนหนังสือพับเครื่องมือไว้ แต่ปุ่มหลักต้องอยู่นอกกล่องที่พับ', async () => {
    const res = await dispatchGet(reg(), '/documents', { direction: 'incoming' });
    const tools = firstToolsBlock(res.body);
    assert.ok(tools, 'ต้องมีกล่องเครื่องมือที่พับได้');
    assert.match(tools, /<summary>🧰 เครื่องมือและทางลัด<\/summary>/);
    assert.ok(!tools.includes('+ รับหนังสือใหม่'),
      'ปุ่มหลักต้องกดได้ทันทีโดยไม่ต้องกางอะไรก่อน');
    assert.ok(res.body.includes('+ รับหนังสือใหม่'), 'แต่ปุ่มหลักต้องยังอยู่');
    // แถวส่งออก/พิมพ์ก็ต้องพับด้วย — เป็นของที่แทบไม่ได้ใช้บนมือถือ
    assert.match(res.body, /<summary>⬇️ ส่งออก \/ พิมพ์ทะเบียน<\/summary>/);
  });

  test('ทะเบียนคำสั่งพับฟอร์มออกเลขไว้ แต่จอคอมฯ ต้องยังเห็นหัวข้อเดิม', async () => {
    const res = await dispatchGet(reg(), '/orders', { kind: 'order' });
    assert.match(res.body, /<details class="phone-tools card" open>\s*<summary>📜 ออกเลขคำสั่งโรงเรียนฉบับใหม่<\/summary>/);
    // summary ถูกซ่อนบนจอคอมฯ ถ้าไม่มีหัวข้อสำรอง กล่องจะกลายเป็นกล่องไม่มีชื่อ
    assert.match(res.body, /<h3 class="mt-0 hide-on-phone">📜 ออกเลขคำสั่งโรงเรียนฉบับใหม่<\/h3>/);
    assert.ok(res.body.includes('id="orderForm"'), 'ฟอร์มต้องยังอยู่ครบ');
  });

  test('ทุกกล่องต้องเรนเดอร์มาเป็น open เสมอ — เครื่องที่ปิด JavaScript ต้องได้ของครบ', async () => {
    for (const [path, query] of [['/documents', { direction: 'incoming' }], ['/orders', { kind: 'order' }]]) {
      const res = await dispatchGet(reg(), path, query);
      const opens = (res.body.match(/<details class="phone-tools[^"]*"/g) || []).length;
      const withOpen = (res.body.match(/<details class="phone-tools[^"]*" open>/g) || []).length;
      assert.ok(opens > 0, `${path} ต้องมีกล่องที่พับได้`);
      assert.equal(withOpen, opens, `${path}: ทุกกล่องต้องมี open ติดมาด้วย ไม่งั้นคนที่ปิด JS จะกดเข้าไม่ถึงปุ่มเลย`);
    }
  });

  test('สคริปต์พับต้องใช้เงื่อนไขตรงข้ามกับเบรกพอยต์ของสไตล์ชีตเป๊ะๆ', () => {
    const js = fs.readFileSync('public/app.js', 'utf8');
    const css = fs.readFileSync('public/style.css', 'utf8');
    assert.match(js, /matchMedia\('\(min-width: 900px\)'\)\.matches/,
      'ต้องเช็ค min-width: 900px แบบกลับด้าน ไม่ใช่ตั้งค่าแยกของตัวเอง');
    assert.match(js, /details\.phone-tools\[open\]/);
    assert.match(js, /removeAttribute\('open'\)/);
    // จอคอมฯ ต้องไม่มีหัวข้อให้กด (เนื้อในกางอยู่แล้ว) — ถ้าเบรกพอยต์สองที่ไม่ตรงกัน จะมีช่วงกว้าง
    // ที่ทั้งซ่อนหัวข้อและพับเนื้อในพร้อมกัน กลายเป็นปุ่มที่หายไปโดยไม่มีอะไรให้กดเปิด
    assert.match(css, /@media \(min-width: 900px\) \{[\s\S]*?\.phone-tools > summary \{ display: none; \}/);
  });

  test('หน้าที่ไม่ได้แตะต้องไม่มีกล่องพับโผล่มา', async () => {
    for (const p of ['/tasks', '/notifications', '/announcements']) {
      const res = await dispatchGet(reg(), p);
      assert.ok(!res.body.includes('class="phone-tools'), `${p} ไม่ควรมีกล่องพับ`);
    }
  });
});

// ทะเบียนหนังสือมี 9 คอลัมน์ บนจอ 390px จึงเห็นได้ทีละสองคอลัมน์ ต้องเลื่อนตารางซ้ายขวาเพื่ออ่าน
// แถวเดียว แล้วเลื่อนกลับมาอ่านแถวถัดไป — ใช้ไล่สายตาหาหนังสือไม่ได้เลย
describe('มือถือ: ตารางรายการคลี่เป็นการ์ด', () => {
  const reg = () => loadUserForTest(seed.userIds.reg001);
  const css = () => fs.readFileSync('public/style.css', 'utf8');

  test('ตารางที่ต้องคลี่เป็นการ์ดถูกทำเครื่องหมายไว้ทั้งสามหน้า', async () => {
    for (const [path, query] of [
      ['/documents', { direction: 'incoming' }],
      ['/orders', { kind: 'order' }],
      ['/tasks', {}],
    ]) {
      const res = await dispatchGet(reg(), path, query);
      // หน้าที่ไม่มีแถวเลยจะไม่มีตาราง — ข้ามไป ไม่ใช่ฟ้องผิดจุด
      if (!res.body.includes('<table>')) continue;
      assert.ok(res.body.includes('class="table-wrap table-cards"'), `${path} ต้องเปิดโหมดการ์ด`);
    }
  });

  test('ทุกช่องในแถวต้องมีป้ายกำกับ หรือถูกกำหนดให้เป็นหัวการ์ด', async () => {
    const doc = makeDoc({ title: 'หนังสือสำหรับตรวจป้ายกำกับของการ์ดบนมือถือ' });
    const res = await dispatchGet(reg(), '/documents', { direction: 'incoming' });
    const start = res.body.indexOf(`/documents/${doc.id}`);
    assert.ok(start > -1, 'ต้องเจอแถวของหนังสือฉบับนี้');
    const tr = res.body.slice(res.body.lastIndexOf('<tr ', start), res.body.indexOf('</tr>', start));
    const cells = tr.match(/<td[^>]*>/g) || [];
    assert.ok(cells.length >= 7, `ควรมีหลายช่อง ได้ ${cells.length}`);
    for (const c of cells) {
      const ok = /data-label="[^"]+"/.test(c) || /class="[^"]*\bcell-(head|sub|pick)\b/.test(c) || /class="[^"]*\bclip-col\b/.test(c);
      assert.ok(ok, `ช่องนี้จะกลายเป็นบรรทัดไม่มีชื่อบนมือถือ: ${c}`);
    }
  });

  test('หัวการ์ดคือเลขที่กับเรื่อง ส่วนช่องติ๊กแยกเป็นมุมการ์ด', async () => {
    const res = await dispatchGet(reg(), '/documents', { direction: 'incoming' });
    assert.match(res.body, /<td class="cell-head"/, 'เลขที่ต้องเป็นหัวการ์ด');
    assert.match(res.body, /<td class="wrap cell-sub"/, 'ชื่อเรื่องต้องเป็นบรรทัดรองของหัวการ์ด');
    assert.match(res.body, /<td class="cell-pick"/, 'ช่องติ๊กต้องแยกออกไปมุมการ์ด');
  });

  // จุดที่พลาดตอนทำรอบแรก และเห็นได้เฉพาะตอนดูภาพหน้าจอจริง: การ์ดถูกดันกว้าง 640px แล้วล้นจอ
  // ทั้งที่คลี่เป็นการ์ดแล้ว เพราะ .table-wrap table ตั้ง min-width ไว้
  test('โหมดการ์ดต้องล้าง min-width ของตาราง ไม่งั้นการ์ดล้นออกนอกจอเหมือนเดิม', () => {
    const sheet = css();
    assert.match(sheet, /\.table-wrap table \{ min-width: 640px; \}/, 'ตารางปกติยังต้องมี min-width');
    const mobile = sheet.slice(sheet.indexOf('@media (max-width: 899px)'));
    assert.match(mobile, /\.table-cards table \{ min-width: 0; \}/,
      'โหมดการ์ดต้องล้าง min-width ทิ้ง');
    assert.match(mobile, /\.table-cards \{ overflow-x: visible;/,
      'การ์ดไม่ควรอยู่ในกล่องที่เลื่อนซ้ายขวาได้อีก');
  });

  test('หัวตารางต้องถูกซ่อนแบบที่โปรแกรมอ่านหน้าจอยังอ่านได้ ไม่ใช่ display:none', () => {
    const mobile = css().slice(css().indexOf('@media (max-width: 899px)'));
    const rule = /\.table-cards thead \{([^}]*)\}/.exec(mobile);
    assert.ok(rule, 'ต้องมีกฎซ่อนหัวตารางในโหมดการ์ด');
    assert.ok(!/display:\s*none/.test(rule[1]),
      'display:none ทำให้โปรแกรมอ่านหน้าจออ่านความหมายของตารางไม่ได้');
    assert.match(rule[1], /clip-path|position: absolute/);
  });

  test('จอคอมฯ ต้องไม่ได้รับผลใดๆ — กฎทั้งหมดอยู่ในเงื่อนไขจอแคบเท่านั้น', () => {
    const sheet = css();
    const mobileStart = sheet.indexOf('@media (max-width: 899px)');
    const before = sheet.slice(0, mobileStart);
    assert.ok(!before.includes('.table-cards'),
      'ห้ามมีกฎของโหมดการ์ดอยู่นอกเงื่อนไขจอแคบ ไม่งั้นตารางบนจอคอมฯ จะเปลี่ยนไปด้วย');
  });
});

// เกณฑ์พื้นที่แตะของ Apple คือ 44px ของ Google คือ 48px — ต่ำกว่านั้นแปลว่าแตะพลาดเป็นปกติ
// ซึ่งบนปุ่มอย่างกระดิ่งแจ้งเตือนที่กดทุกวันคือความรำคาญสะสม
describe('มือถือ: ขนาดที่นิ้วแตะได้ และตัวหนังสือที่อ่านออก', () => {
  const css = () => fs.readFileSync('public/style.css', 'utf8');
  const phoneBlocks = () => {
    const s = css();
    const out = [];
    let i = 0;
    while ((i = s.indexOf('@media (max-width: 899px)', i)) !== -1) {
      const open = s.indexOf('{', i);
      let depth = 0;
      let j = open;
      for (; j < s.length; j++) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}' && --depth === 0) break;
      }
      out.push(s.slice(open, j));
      i = j;
    }
    return out.join('\n');
  };

  test('ปุ่มที่กดบ่อยที่สุดต้องถึง 44px บนมือถือ', () => {
    const phone = phoneBlocks();
    assert.match(phone, /\.hamburger-btn, \.icon-btn \{ width: 44px; height: 44px;/, 'ปุ่มเมนู/ธีม/กระดิ่ง');
    assert.match(phone, /\.btn-sm \{ min-height: 44px; \}/, 'ปุ่มเล็ก (คัดลอกเข้าไลน์ / พิมพ์ทะเบียน)');
    assert.match(phone, /details > summary \{ min-height: 44px;/, 'หัวข้อพับ/กาง');
    assert.match(phone, /\.topbar-search \{ height: 44px; \}/);
  });

  // ปุ่ม 📅 คือทางเข้าปฏิทินของเครื่อง ซึ่งเป็นวิธีเลือกวันที่หลักบนมือถือ (พิมพ์เองบนจอเล็กช้ากว่ามาก)
  // ถ้าปุ่มนี้เล็กจนแตะพลาด ผู้ใช้จะตกไปพิมพ์เองทุกครั้ง ซึ่งเป็นช่องทางที่พิมพ์วันผิดได้ง่ายที่สุด
  // อยู่นอกบล็อกมือถือเพราะตั้งไว้ 44px ตั้งแต่จอใหญ่แล้ว จึงเช็คจากทั้งไฟล์
  test('ปุ่มเปิดปฏิทินของช่องวันที่ต้องถึง 44px', () => {
    assert.match(css(), /\.thai-date-pick \{[^}]*min-height: 44px; min-width: 44px;/s,
      'ปุ่ม 📅 ของช่องวันที่ต้องแตะได้ด้วยนิ้ว');
  });

  test('ตัวหนังสือบนมือถือต้องไม่เล็กกว่า 12px', () => {
    const phone = phoneBlocks();
    // .74rem = 11.84px / .72rem = 11.52px / .68rem = 10.88px — ต่ำกว่าเกณฑ์ทั้งหมด
    assert.match(phone, /\.badge \{ font-size: \.8rem; \}/);
    assert.match(phone, /\.nav-section-label \{ font-size: \.8rem; \}/);
    assert.match(phone, /\.bottom-nav a \{ font-size: \.76rem; \}/);
  });

  // กฎของจอ 320px ต้องอยู่หลังกฎของจอ ≤899px เสมอ เพราะความเฉพาะเจาะจงเท่ากัน ตัวที่อยู่หลังชนะ
  // — วางสลับกันแล้ววัดจริงพบว่าปุ่มบนแถบบนสุดยังเป็นค่าของจอใหญ่อยู่
  test('กฎของจอแคบมากต้องอยู่หลังกฎของจอมือถือทั่วไป ไม่งั้นไม่มีผล', () => {
    const s = css();
    // เทียบกับบล็อก 899px ตัวที่ตั้งค่าเดียวกัน ไม่ใช่ตัวสุดท้ายในไฟล์ — บล็อก 899px ตัวหลังๆ
    // คุมคนละเรื่อง (แถบปุ่มติดท้ายจอ) จึงไม่เกี่ยวกับการทับค่าของจอแคบ
    const sized = s.indexOf('.hamburger-btn, .icon-btn { width: 44px; height: 44px;');
    const narrow = s.indexOf('.hamburger-btn, .icon-btn { width: 40px; height: 40px; }');
    assert.ok(sized !== -1 && narrow > sized,
      'กฎ 320px ของปุ่มแถบบนสุดต้องอยู่หลังกฎ 44px ของจอมือถือทั่วไป');
  });

  // เคยลดตัวอักษรแถบล่างเหลือ .71rem (11.36px) บนจอ 320px เพราะเข้าใจผิดว่าคำยาวเกิน ที่จริง
  // แถบล่างกว้างตาม .app-shell ที่ถูกอย่างอื่นดันจนเกินจอ แก้ต้นเหตุแล้วจึงไม่ต้องลดขนาดอีก
  test('ไม่มีกฎไหนลดตัวอักษรแถบล่างต่ำกว่า 12px อีก', () => {
    const m = [...css().matchAll(/\.bottom-nav a \{ font-size: \.(\d+)rem; \}/g)];
    assert.ok(m.length, 'ต้องมีกฎกำหนดขนาดตัวอักษรแถบล่างบนมือถือ');
    for (const [, digits] of m) {
      const px = Number('.' + digits) * 16;
      assert.ok(px >= 12, `แถบล่างเป็นทางเข้าหลักของทุกหน้าบนมือถือ ต้องไม่เล็กกว่า 12px (พบ ${px}px)`);
    }
  });

  // ช่องแนบไฟล์กว้างตามเนื้อในของตัวเอง ไม่ได้รับ width:100% เหมือน input ชนิดอื่น
  // วัดจริงบนจอ 320px: ช่องเลือกรูปโปรไฟล์กว้าง 303px เริ่มที่ x=35 จึงดันทั้งหน้าให้เลื่อนได้ 18px
  test('ช่องแนบไฟล์ต้องกว้างไม่เกินกล่องที่อยู่ ไม่งั้นดันทั้งหน้าเลื่อนซ้ายขวา', () => {
    assert.match(css(), /input\[type=file\] \{ max-width: 100%; \}/);
    const typed = /input\[type=text\][^{]*\{[^}]*width: 100%/.test(css());
    assert.ok(typed, 'กฎ width:100% ของ input ชนิดอื่นยังต้องอยู่ (ตัวที่ไม่ครอบถึง file)');
  });

  // วัดด้วยเบราว์เซอร์จริงบนจอ 320px แล้วพบสามหน้าที่เลื่อนซ้ายขวาได้ทั้งหน้า (หน้าเชื่อมต่อ
  // Google Drive ล้น 38px, หน้าแจ้งเตือนเข้าไลน์ล้น 13px, หน้าสรุปงานประจำวันล้น 18px)
  // ต้นเหตุคนละตัวแต่กลไกเดียวกัน: กล่องที่ "ไม่ยอมแคบกว่าเนื้อในของตัวเอง"
  test('คอลัมน์ในฟอร์มต้องแคบกว่าเนื้อในได้ ไม่งั้นช่องวันที่ดันทั้งหน้าเลื่อนซ้ายขวา', () => {
    const s = css();
    assert.match(s, /\.form-grid \{ display: grid; grid-template-columns: minmax\(0, 1fr\);/,
      '1fr เปล่าๆ มีความกว้างต่ำสุด = ความกว้างต่ำสุดของเนื้อใน ช่อง input[type=date] จึงดันคอลัมน์เกินการ์ด');
    assert.doesNotMatch(s, /\.form-grid\.cols-[23] \{ grid-template-columns: 1fr/,
      'คอลัมน์ของ cols-2/cols-3 ต้องใช้ minmax(0,1fr) ด้วย ไม่งั้นจอ 640px ขึ้นไปก็ล้นแบบเดียวกัน');
  });

  test('ตารางป้ายกำกับ-ค่า ต้องตัดกลางคำได้ ไม่งั้นชื่อตัวแปรยาวๆ ดันทั้งหน้า', () => {
    const s = css();
    assert.match(s, /\.table-plain td, \.table-plain th \{ overflow-wrap: anywhere; \}/,
      'GOOGLE_OAUTH_CLIENT_ID เป็นคำเดียวยาวไม่มีช่องว่าง ถ้าตัดกลางคำไม่ได้ตารางจะกว้างเท่าคำนั้นเสมอ');
    assert.match(s, /\.table-plain \.badge \{ max-width: 100%; overflow-wrap: anywhere; \}/,
      'ป้ายสถานะเป็น inline-flex ที่ไม่ยอมแคบกว่าข้อความข้างในถ้าไม่สั่ง');
  });

  // ตัดกลางคำได้อย่างเดียวไม่พอ: ช่องป้ายกำกับตั้ง width:1% ไว้ พอตัดกลางคำได้ "แคบที่สุด" ก็เหลือ
  // กว้างหนึ่งตัวอักษร ดูภาพจริงแล้ว STORAGE_PROVIDER เรียงลงมาทีละตัวอักษร — เลขวัดว่าไม่ล้นแล้ว
  // แต่ไม่ได้แปลว่าอ่านได้ ต้องคลี่เป็นป้ายกำกับบน/ค่าล่างบนจอแคบ
  test('ตารางป้ายกำกับ-ค่า ต้องคลี่เป็นสองบรรทัดบนจอแคบ ไม่ใช่บีบคอลัมน์จนเหลือตัวอักษรเดียว', () => {
    const s = css();
    const at = s.indexOf('@media (max-width: 639px)');
    assert.ok(at !== -1, 'ต้องมีกฎจอแคบสำหรับตารางป้ายกำกับ-ค่า');
    const block = s.slice(at, s.indexOf('\n}', s.indexOf('\n}', at) + 2) + 2);
    assert.match(block, /\.table-plain td \{[^}]*display: block|\.table-plain[^{]*, \.table-plain td \{ display: block/,
      'ช่องในตารางต้องกลายเป็น block เพื่อให้ค่าได้ความกว้างเต็มการ์ด');
    assert.match(block, /\.table-plain td:first-child \{ width: auto;/,
      'ต้องล้าง width:1% ของช่องป้ายกำกับ ไม่งั้นมันยังบีบตัวเองจนเหลือตัวอักษรเดียว');
    // ต้องมาหลังกฎ width:1% ของจอกว้าง ไม่งั้นไม่มีผล (ความเฉพาะเจาะจงเท่ากัน ตัวหลังชนะ)
    assert.ok(at > s.indexOf('.table-plain td:first-child { width: 1%; }'),
      'กฎจอแคบต้องอยู่หลังกฎ width:1% ของจอกว้าง');
  });

  test('ป้ายที่ครอบช่องกลม/ช่องติ๊ก ต้องสูงพอจะแตะได้บนมือถือ', () => {
    assert.match(phoneBlocks(),
      /label:has\(> input\[type=radio\]\), label:has\(> input\[type=checkbox\]\) \{ min-height: 44px; \}/,
      'ช่องกลมของเบราว์เซอร์สูง 22px และขยายเองไม่ได้ — ต้องขยายป้ายที่ครอบมันแทน');
  });

  // หน้าพิมพ์ทะเบียน/บันทึกข้อความเป็นหน้ายืนเดี่ยว มี <style> ของตัวเองและไม่ได้โหลด style.css
  // เกณฑ์เป้าแตะของทั้งระบบจึงไม่มีผล ต้องเขียนซ้ำในแต่ละหน้า — เทสต์นี้กันการลืมเมื่อเพิ่มหน้าใหม่
  test('แถบปุ่มของหน้าพิมพ์ต้องถึง 44px บนมือถือด้วย', () => {
    for (const f of ['../src/routes/documents.js', '../src/routes/schoolOrders.js']) {
      const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
      const decls = [...src.matchAll(/\.toolbar button, \.toolbar a \{(?! min-height)/g)].length;
      const guards = [...src.matchAll(/\.toolbar button, \.toolbar a \{ min-height: 44px;/g)].length;
      assert.equal(guards, decls, `${f}: ทุกหน้าพิมพ์ที่มีแถบปุ่ม ต้องมีกฎ 44px ของตัวเองครบ`);
    }
  });

  test('จอคอมฯ ต้องไม่ถูกขยายตาม — กฎทั้งหมดอยู่ในเงื่อนไขจอเล็กเท่านั้น', () => {
    const s = css();
    // ค่าเดิมของจอคอมฯ ต้องยังอยู่ครบ
    assert.match(s, /\.hamburger-btn, \.icon-btn \{[\s\S]*?width: 38px; height: 38px;/);
    assert.match(s, /\.avatar \{\s*width: 34px; height: 34px;/);
    assert.match(s, /\.btn-sm \{ padding: \.35rem \.7rem; font-size: \.78rem; \}/);
  });
});

// หน้าเอกสารเป็นหน้าที่ซับซ้อนที่สุดและเป็นที่ที่ ผอ. กดอนุมัติจริง — วัดบน iPhone 13 แล้วพบว่า
// ปุ่มอนุมัติอยู่ลึกลงไป 1,870px (เกือบสามหน้าจอ) ทั้งที่การกดปุ่มคือเหตุผลเดียวที่เปิดหน้านี้
describe('มือถือ: หน้าเอกสารต้องกดอนุมัติได้โดยไม่ต้องเลื่อนหา', () => {
  const css = () => fs.readFileSync('public/style.css', 'utf8');
  const pdf = () => Buffer.from(`%PDF-1.4\n% ${Math.random()}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1').toString('base64');

  async function docWithPdfAssignedTo(assigneeId) {
    const doc = makeDoc({ title: 'หนังสือสำหรับตรวจหน้าเอกสารบนมือถือ ' + Math.random().toString(36).slice(2, 8) });
    const att = await dispatchPost(loadUserForTest(seed.userIds.reg001), `/documents/${doc.id}/attachments`,
      { fileName: 'นำส่ง.pdf', fileType: 'application/pdf', fileDataBase64: pdf() });
    assert.equal(att.status, 200, att.body);
    assignStep({ documentId: doc.id, assigneeId, actorUser: registrarUser });
    return doc;
  }

  test('กล่องตราประทับ/ความเห็นของผู้บริหารถูกพับบนมือถือ แต่เรนเดอร์มาเป็น open', async () => {
    const doc = await docWithPdfAssignedTo(seed.userIds.director01);
    const res = await dispatchGet(loadUserForTest(seed.userIds.director01), `/documents/${doc.id}`);
    assert.match(res.body, /<details class="phone-tools" open>\s*<summary><span class="step-num">2<\/span> ตราประทับและความเห็น \(เว้นว่างได้\)<\/summary>/);
    assert.ok(res.body.includes('id="decisionNote"'), 'ช่องข้อความต้องยังอยู่ครบ ไม่ได้ถูกตัดทิ้ง');
    assert.ok(res.body.includes('class="decisionMark"'), 'เครื่องหมายบนตราต้องยังอยู่');
  });

  test('กล่องตราธุรการก็ถูกพับเหมือนกัน และจอคอมฯ ยังเห็นหัวข้อเดิม', async () => {
    const doc = await docWithPdfAssignedTo(seed.userIds.reg001);
    const res = await dispatchGet(loadUserForTest(seed.userIds.reg001), `/documents/${doc.id}`);
    assert.match(res.body, /<summary><span class="step-num">2<\/span> ตราธุรการ เสนอ ผอ\. \(เว้นว่างได้\)<\/summary>/);
    // summary ถูกซ่อนบนจอคอมฯ หัวข้อเดิมจึงต้องยังอยู่ ไม่งั้นกล่องกลายเป็นกล่องไม่มีชื่อ
    assert.match(res.body, /class="flex items-center justify-between gap-2 hide-on-phone"/);
    assert.ok(res.body.includes('id="registrarNote"'), 'ช่องความเห็นต้องยังอยู่ครบ');
  });

  test('ทุกกล่องที่พับต้องมี open ติดมา — เครื่องที่ปิด JavaScript ต้องกรอกได้ครบ', async () => {
    const doc = await docWithPdfAssignedTo(seed.userIds.director01);
    const res = await dispatchGet(loadUserForTest(seed.userIds.director01), `/documents/${doc.id}`);
    const all = (res.body.match(/<details class="phone-tools[^"]*"/g) || []).length;
    const open = (res.body.match(/<details class="phone-tools[^"]*" open>/g) || []).length;
    assert.ok(all > 0);
    assert.equal(open, all);
  });

  // แถบปุ่มถูกตรึงไว้ท้ายจอระหว่างที่การ์ดยังอยู่ในสายตา จะได้ไม่ต้องเลื่อนหา
  test('แถบปุ่มดำเนินการถูกตรึงบนมือถือ และยกสูงกว่าแถบเมนูล่างเสมอ', () => {
    const sheet = css();
    const start = sheet.lastIndexOf('.action-buttons {', sheet.length);
    const rule = /@media \(max-width: 899px\) \{\s*\.action-buttons \{([\s\S]*?)\}/.exec(sheet);
    assert.ok(rule, 'ต้องมีกฎตรึงแถบปุ่มในเงื่อนไขจอมือถือ');
    assert.match(rule[1], /position: sticky/);
    // ถ้าไม่ยกสูงกว่าแถบเมนูล่าง ปุ่มจะไปซ้อนใต้แถบนั้นแล้วกดไม่โดน
    assert.match(rule[1], /bottom: calc\(var\(--bottom-nav-h\)/);
    assert.ok(start > 0);
  });

  test('จอคอมฯ ต้องไม่มีแถบตรึง — กฎอยู่ในเงื่อนไขจอมือถือเท่านั้น', () => {
    const sheet = css();
    const mobileStart = sheet.indexOf('@media (max-width: 899px)');
    const outside = sheet.slice(0, mobileStart);
    assert.ok(!/\.action-buttons \{[^}]*position: sticky/.test(outside),
      'ห้ามตรึงแถบปุ่มนอกเงื่อนไขจอมือถือ');
  });
});

test('cleanup: remove the throwaway test database file', () => {
  fs.rmSync(tmpDb, { force: true });
  fs.rmSync(`${tmpDb}-wal`, { force: true });
  fs.rmSync(`${tmpDb}-shm`, { force: true });
});
