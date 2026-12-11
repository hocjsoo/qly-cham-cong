// ==============================================
// tests/runner.js - Bộ Chạy Kiểm Thử Toàn Diện (Master Test Runner)
// ET Office Portal — Zero-Impact Isolated Test Engine
// ==============================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'https://qly-cham-cong.vercel.app';
delete process.env.MONGODB_URI;
delete process.env.DATABASE_URL;

const fs = require('fs');
const path = require('path');

// Backend Suites
const runDatabaseBackupTests = require('./unit/databaseBackup.test');
const runHaversineTests = require('./unit/haversine.test');
const runAttendanceTests = require('./unit/attendance.test');
const runRoleTests = require('./unit/roleMiddleware.test');
const runAuthorizationScopeTests = require('./unit/authorizationScope.test');
const runEmploymentStatusTests = require('./unit/employmentStatus.test');
const runCompanyRequestsPrivacyTests = require('./unit/companyRequestsPrivacy.test');
const runTimesheetTests = require('./unit/timesheetLock.test');
const runRequestTests = require('./unit/requestWorkflow.test');
const runDeviceFraudTests = require('./unit/deviceFingerprint.test');
const runUserManagementTests = require('./unit/userManagement.test');
const runCorrectionTests = require('./unit/correctionWorkflow.test');
const runHolidayTests = require('./unit/holidayMatrix.test');
const runHolidayMultiplierTests = require('./unit/holidayMultiplier.test');
const runProjectSiteTests = require('./unit/projectSite.test');
const runNotificationTests = require('./unit/notificationBroadcast.test');
const runDashboardStatsTests = require('./unit/dashboardStats.test');
const runExportTests = require('./unit/exportCalculations.test');
const runPasswordAuthTests = require('./unit/passwordAuthLifecycle.test');
const runEmailSecurityTests = require('./unit/emailSecurity.test');
const runMultiOfficeTests = require('./unit/multiOfficeLocation.test');
const runSystemSettingsTests = require('./unit/systemSettings.test');
const runVehicleParkingTests = require('./unit/vehicleParkingManagement.test');
const { runExpenseManagementTests } = require('./unit/expenseManagement.test');
const runFundManagementTests = require('./unit/fundManagement.test');
const { runLeaderboardRankingTests } = require('./unit/leaderboardRanking.test');
const runTtsWeeklyScheduleTests = require('./unit/ttsWeeklySchedule.test');
const runOvernightShiftAndOtTests = require('./unit/overnightShiftAndOt.test');
const runE2EScenarioTests = require('./integration/e2eScenario.test');
const runAdvancedScenariosTests = require('./integration/advancedScenarios.test');
const runControllerIntegrationTests = require('./integration/controllerIntegration.test');
const runAttendancePayloadTests = require('./integration/attendancePayload.test');
const runDashboardPerformanceTests = require('./performance/dashboardPerformance.test');
const runRequestHttpPipelineTests = require('./integration/requestHttpPipeline.test');
const runTtsScheduleHttpTests = require('./integration/ttsScheduleHttp.test');
const runPayrollTimesheetTests = require('./unit/payrollTimesheet.test');
const runEngineGoldenTests = require('./unit/engineGolden.test');
const runPayrollTimesheetHttpTests = require('./integration/payrollTimesheetHttp.test');
const runTimesheetLockGuardTests = require('./integration/timesheetLockGuard.test');
const runServerSecurityMiddlewareTests = require('./integration/serverSecurityMiddleware.test');

// Expert QA & Process Validation Suites
const runExpertRequestApprovalTests = require('./unit/expertRequestApproval.test');
const runExpertTimeDateAdjusterTests = require('./unit/expertTimeDateAdjuster.test');

// Frontend UI Suites
const runClientAuthStoreTests = require('./unit/clientAuthStore.test');
const runClientThemeTests = require('./unit/clientTheme.test');
const runClientNavAccessTests = require('./unit/clientNavAccess.test');
const runClientDeviceFingerprintTests = require('./unit/clientDeviceFingerprint.test');
const runClientExportCsvTests = require('./unit/clientExportCsv.test');
const runClientUiBadgesTests = require('./unit/clientUiBadges.test');

// Performance & High-Load Benchmarks Suite
const runPerformanceTests = require('./performance/performanceBenchmarks.test');

// Advanced Resilience: Concurrency, Fuzzing, Rollback & Mutation Testing
const runConcurrencyTests = require('./concurrency/raceCondition.test');
const runFuzzingTests = require('./security/fuzzingPayloads.test');
const runTask4RbacTests = require('./security/task4RbacReplay.test');
const runTransactionRollbackTests = require('./integration/transactionRollback.test');
const runMutationTests = require('./mutation/mutationEngine.test');

// ANSI Color Codes
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const CYAN = '\x1b[36m';
const BLUE = '\x1b[34m';
const MAGENTA = '\x1b[35m';

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failedDetails = [];

function assert(condition, testName, details = '') {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ${GREEN}✓ [PASS]${RESET} ${testName} ${details ? `${CYAN}(${details})${RESET}` : ''}`);
  } else {
    failedTests++;
    const errMsg = `  ${RED}✗ [FAIL]${RESET} ${testName} ${details ? `(${details})` : ''}`;
    console.error(errMsg);
    failedDetails.push({ testName, details });
  }
}


// QA-2(b): đối chiếu file *.test.js trên đĩa với danh sách import trong runner.
// File trên đĩa nhưng chưa được import -> FAIL (exit != 0), không tự làm đỏ CI
// khi mọi file đều đã được import (đã kiểm chứng lúc sửa runner).
function findOrphanTestFiles() {
  const disk = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.test.js')) disk.push(path.relative(__dirname, full).split(path.sep).join('/'));
    }
  })(__dirname);
  const src = fs.readFileSync(__filename, 'utf8');
  const imported = new Set([...src.matchAll(/require\('(\.\/[^']+\.test)'\)/g)].map((m) => m[1].slice(2) + '.js'));
  // QA-4 (đợt 2): suite trong tests/db/ chạy bằng entrypoint riêng `npm run test:db`
  // (MongoMemoryReplSet, KHÔNG thuộc runner mặc định) -> loại trừ khỏi orphan-check.
  return disk.filter((f) => !f.startsWith('db/') && !imported.has(f));
}

async function runAllTests() {
  const startTime = Date.now();

  console.log(`\n${BOLD}${BLUE}╔═════════════════════════════════════════════════════════════════════════╗${RESET}`);
  console.log(`${BOLD}${BLUE}║        🧪 ET OFFICE PORTAL — HỆ THỐNG KIỂM THỬ TOÀN DIỆN               ║${RESET}`);
  console.log(`${BOLD}${BLUE}║        🛡️ CHẾ ĐỘ CÁCH LY (ZERO IMPACT) — 100% AN TOÀN VỚI PROD          ║${RESET}`);
  console.log(`${BOLD}${BLUE}╚═════════════════════════════════════════════════════════════════════════╝${RESET}\n`);

  // QA-2(b): đối chiếu đĩa vs import — file sót => fail, suite vẫn chạy tiếp
  for (const orphan of findOrphanTestFiles()) {
    failedTests++;
    failedDetails.push({ testName: `orphan-test-file: ${orphan}`, details: 'file *.test.js trên đĩa chưa được import trong runner.js — thêm vào danh sách import/suites' });
    console.error(`  ${RED}${BOLD}✗ [FAIL] orphan-test-file:${RESET} ${orphan} — chưa được import trong runner.js`);
  }

  // QA-2(a): mỗi suite chạy trong try/catch riêng — 1 suite throw thì ghi fail có tên suite, các suite sau VẪN chạy
  const suites = [
    ['runHaversineTests', runHaversineTests, true],
    ['runAttendanceTests', runAttendanceTests, true],
    ['runRoleTests', runRoleTests, true],
    ['runAuthorizationScopeTests', runAuthorizationScopeTests, true],
    ['runEmploymentStatusTests', runEmploymentStatusTests, true],
    ['runCompanyRequestsPrivacyTests', runCompanyRequestsPrivacyTests, true],
    ['runTimesheetTests', runTimesheetTests, true],
    ['runRequestTests', runRequestTests, true],
    ['runDeviceFraudTests', runDeviceFraudTests, true],
    ['runUserManagementTests', runUserManagementTests, true],
    ['runCorrectionTests', runCorrectionTests, true],
    ['runHolidayTests', runHolidayTests, true],
    ['runHolidayMultiplierTests', runHolidayMultiplierTests, true],
    ['runProjectSiteTests', runProjectSiteTests, true],
    ['runNotificationTests', runNotificationTests, true],
    ['runDatabaseBackupTests', runDatabaseBackupTests, true],
    ['runDashboardStatsTests', runDashboardStatsTests, true],
    ['runExportTests', runExportTests, true],
    ['runPasswordAuthTests', runPasswordAuthTests, true],
    ['runEmailSecurityTests', runEmailSecurityTests, true],
    ['runMultiOfficeTests', runMultiOfficeTests, true],
    ['runSystemSettingsTests', runSystemSettingsTests, true],
    ['runVehicleParkingTests', runVehicleParkingTests, true],
    ['runExpenseManagementTests', runExpenseManagementTests, false],
    ['runFundManagementTests', runFundManagementTests, true],
    ['runLeaderboardRankingTests', runLeaderboardRankingTests, false],
    ['runTtsWeeklyScheduleTests', runTtsWeeklyScheduleTests, true],
    ['runPayrollTimesheetTests', runPayrollTimesheetTests, true],
    ['runEngineGoldenTests', runEngineGoldenTests, true],
    ['runOvernightShiftAndOtTests', runOvernightShiftAndOtTests, true],
    ['runClientAuthStoreTests', runClientAuthStoreTests, true],
    ['runClientThemeTests', runClientThemeTests, true],
    ['runClientNavAccessTests', runClientNavAccessTests, true],
    ['runClientDeviceFingerprintTests', runClientDeviceFingerprintTests, true],
    ['runClientExportCsvTests', runClientExportCsvTests, true],
    ['runClientUiBadgesTests', runClientUiBadgesTests, true],
    ['runE2EScenarioTests', runE2EScenarioTests, true],
    ['runAdvancedScenariosTests', runAdvancedScenariosTests, true],
    ['runExpertRequestApprovalTests', runExpertRequestApprovalTests, true],
    ['runExpertTimeDateAdjusterTests', runExpertTimeDateAdjusterTests, true],
    ['runControllerIntegrationTests', runControllerIntegrationTests, true],
    ['runAttendancePayloadTests', runAttendancePayloadTests, true],
    ['runDashboardPerformanceTests', runDashboardPerformanceTests, true],
    ['runRequestHttpPipelineTests', runRequestHttpPipelineTests, true],
    ['runTtsScheduleHttpTests', runTtsScheduleHttpTests, true],
    ['runPayrollTimesheetHttpTests', runPayrollTimesheetHttpTests, true],
    ['runTimesheetLockGuardTests', runTimesheetLockGuardTests, true],
    ['runServerSecurityMiddlewareTests', runServerSecurityMiddlewareTests, true],
    ['runPerformanceTests', runPerformanceTests, true],
    ['runConcurrencyTests', runConcurrencyTests, true],
    ['runFuzzingTests', runFuzzingTests, true],
    ['runTask4RbacTests', runTask4RbacTests, true],
    ['runTransactionRollbackTests', runTransactionRollbackTests, true],
    ['runMutationTests', runMutationTests, true],
  ];
  for (const [name, fn, useAssert] of suites) {
    try {
      if (useAssert) await fn(assert); else await fn();
    } catch (err) {
      failedTests++;
      failedDetails.push({ testName: `suite:${name}`, details: err && err.message ? err.message : String(err) });
      console.error(`\n${RED}${BOLD}✗ [FAIL] suite:${name}${RESET} — suite throw, các suite sau vẫn chạy:`, err);
    }
  }

  const duration = Date.now() - startTime;
  const passRate = totalTests > 0 ? Math.round((passedTests / totalTests) * 100) : 0;

  console.log(`\n${BOLD}=========================================================================${RESET}`);
  console.log(`${BOLD}📊 BÁO CÁO TỔNG KẾT KẾT QUẢ KIỂM THỬ (TEST SUMMARY REPORT)${RESET}`);
  console.log(`-------------------------------------------------------------------------`);
  console.log(`  • Tổng số kịch bản test (Test Cases) : ${BOLD}${totalTests}${RESET}`);
  console.log(`  • Kịch bản ĐẠT (Passed)              : ${GREEN}${BOLD}${passedTests}${RESET}`);
  console.log(`  • Kịch bản LỖI (Failed)              : ${failedTests > 0 ? RED : GREEN}${BOLD}${failedTests}${RESET}`);
  console.log(`  • Tỷ lệ thành công (Pass Rate)       : ${passRate === 100 ? GREEN : YELLOW}${BOLD}${passRate}%${RESET}`);
  console.log(`  • Thời gian thực thi (Execution)     : ${CYAN}${duration}ms${RESET}`);
  console.log(`  • Cơ sở dữ liệu Prod (MongoDB Atlas) : ${GREEN}${BOLD}HOÀN TOÀN NGUYÊN VẸN (0 TÁC ĐỘNG)${RESET}`);
  console.log(`=========================================================================\n`);

  if (failedTests === 0) {
    console.log(`${GREEN}${BOLD}🎉 TẤT CẢ KỊCH BẢN KIỂM THỬ ĐÃ VƯỢT QUA 100%! HỆ THỐNG HOẠT ĐỘNG HOÀN HẢO.${RESET}\n`);
    process.exit(0);
  } else {
    console.log(`${RED}${BOLD}❌ CÓ ${failedTests} KỊCH BẢN THẤT BẠI. VUI LÒNG KIỂM TRA LẠI CHI TIẾT TRÊN.${RESET}\n`);
    if (failedDetails.length > 0) {
      console.log('Chi tiết lỗi:', JSON.stringify(failedDetails, null, 2));
    }
    process.exit(1);
  }
}

runAllTests();
