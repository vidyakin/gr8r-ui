/* Реестр узлов. Новый узел = новый файл в этой папке (описание + схема параметров + исполнитель) и одна строка ниже. */
import type { AnyNodeDef } from '../types';
import aiEmployeeRun from './action-ai-employee-run';
import kbItemCreated from './trigger-kb-item-created';
import submitApproval from './action-submit-approval';
import approvalCompleted from './trigger-approval-completed';
import approvalStepOverdue from './trigger-approval-step-overdue';
import addComment from './action-add-comment';
import assignLead from './action-assign-lead';
import createLead from './action-create-lead';
import createTask from './action-create-task';
import moveDeal from './action-move-deal';
import httpRequest from './action-http-request';
import notify from './action-notify';
import telegramSend from './action-telegram-send';
import emailSend from './action-email-send';
import sendStockReport from './action-send-stock-report';
import emailReceived from './trigger-email-received';
import updateField from './action-update-field';
import branch from './flow-branch';
import delay from './flow-delay';
import condition from './logic-condition';
import fieldChanged from './trigger-field-changed';
import documentPaid from './trigger-document-paid';
import dealLost from './trigger-deal-lost';
import dealStageChanged from './trigger-deal-stage-changed';
import dealStageOverdue from './trigger-deal-stage-overdue';
import fleetDocumentExpiring from './trigger-fleet-document-expiring';
import tripStatus from './trigger-trip-status';
import dealWon from './trigger-deal-won';
import caseCreated from './trigger-case-created';
import caseSlaBreached from './trigger-case-sla-breached';
import caseStatusChanged from './trigger-case-status-changed';
import leadCreated from './trigger-lead-created';
import leadStatusChanged from './trigger-lead-status-changed';
import manual from './trigger-manual';
import mrpSignal from './trigger-mrp-signal';
import paymentPosted from './trigger-payment-posted';
import recordCreated from './trigger-record-created';
import recordUpdated from './trigger-record-updated';
import schedule from './trigger-schedule';

export const NODE_LIST: AnyNodeDef[] = [
  // Триггеры
  recordCreated,
  recordUpdated,
  fieldChanged,
  schedule,
  manual,
  paymentPosted,
  documentPaid,
  caseCreated,
  caseStatusChanged,
  caseSlaBreached,
  leadCreated,
  leadStatusChanged,
  dealStageChanged,
  dealWon,
  dealLost,
  dealStageOverdue,
  fleetDocumentExpiring,
  tripStatus,
  approvalCompleted,
  approvalStepOverdue,
  emailReceived,
  mrpSignal,
  kbItemCreated,
  // Условия и управление потоком
  condition,
  delay,
  branch,
  // Действия
  updateField,
  createTask,
  notify,
  httpRequest,
  telegramSend,
  emailSend,
  sendStockReport,
  addComment,
  createLead,
  assignLead,
  moveDeal,
  submitApproval,
  aiEmployeeRun,
];

export const NODE_DEFS: Record<string, AnyNodeDef> = Object.fromEntries(NODE_LIST.map(n => [n.type, n]));
if (Object.keys(NODE_DEFS).length !== NODE_LIST.length) throw new Error('Duplicate node type in the registry');
