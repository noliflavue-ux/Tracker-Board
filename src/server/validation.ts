import { z } from 'zod';

const caseTypeEnum = z.enum([
  'order',
  'return',
  'invoice',
  'family_school',
  'home_energy',
  'real_estate',
  'contract',
  'it_tech',
  'general',
]);

const urgencyEnum = z.enum(['Niedrig', 'Normal', 'Hoch', 'Kritisch']);
const authRoleEnum = z.enum(['admin', 'user', 'hermes_agent', 'n8n_service', 'readonly_integration']);

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    // Block cloud metadata link-local IP to prevent cloud metadata SSRF
    if (parsed.hostname === '169.254.169.254' || parsed.hostname === 'metadata.google.internal') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export const httpUrlSchema = z
  .string()
  .trim()
  .min(8)
  .max(500)
  .refine(isSafeHttpUrl, 'URL muss mit http:// oder https:// beginnen und darf keine Metadaten-IP sein.');

export const setupAdminSchema = z.object({
  username: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9._-]+$/),
  displayName: z.string().trim().min(2).max(100).optional(),
  password: z.string().min(8, 'Passwort muss mindestens 8 Zeichen lang sein.').max(128),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1).max(80),
  password: z.string().min(1).max(128),
});

export const createUserSchema = z.object({
  username: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9._-]+$/),
  displayName: z.string().trim().min(2).max(100),
  role: authRoleEnum,
  password: z.string().min(8).max(128),
});

export const createServiceTokenSchema = z.object({
  name: z.string().trim().min(2).max(80),
  role: authRoleEnum,
});

export const createCaseSchema = z.object({
  caseTypeId: caseTypeEnum.default('general'),
  title: z.string().trim().min(1, 'Ein Vorgangstitel ist erforderlich.').max(240),
  description: z.string().trim().max(4000).default(''),
  urgency: urgencyEnum.optional(),
  nextStep: z.string().trim().max(400).optional(),
  waitingOnParty: z.string().trim().max(160).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  relatedCaseIds: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  items: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().trim().min(1).max(200),
        quantity: z.number().int().min(1).max(1000),
        deliveredQuantity: z.number().int().min(0).max(1000).default(0),
        returnedQuantity: z.number().int().min(0).max(1000).default(0),
        unitPriceCents: z.number().int().min(0).default(0),
        shipmentRef: z.string().trim().max(120).optional(),
        status: z.enum(['ordered', 'shipped', 'delivered', 'returned', 'complaint']).default('ordered'),
      })
    )
    .max(50)
    .optional(),
  deadlines: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        dueAt: z.string().datetime({ offset: true }).or(z.string().min(10)),
        kind: z.enum(['payment', 'return_window', 'cancellation', 'registration', 'delivery', 'meter', 'general']),
        completed: z.boolean().default(false),
        confirmedByHuman: z.boolean().default(false),
        sourceId: z.string().max(120).optional(),
      })
    )
    .max(20)
    .optional(),
});

export const transitionCaseSchema = z.object({
  targetState: z.string().trim().min(1).max(80),
  expectedVersion: z.number().int().min(1).optional(),
  eventOccurredAt: z.string().min(10).max(60).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  note: z.string().trim().max(1000).optional(),
  isExplicitCorrection: z.boolean().optional(),
});

export const commentSchema = z.object({
  text: z.string().trim().min(1, 'Kommentartext fehlt.').max(4000),
});

export const refundSchema = z.object({
  confirmedAmountCents: z.number().int().min(0).max(100_000_000),
  note: z.string().trim().max(1000).optional(),
});

export const vikunjaSyncSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  actionRequired: z.string().trim().max(1000).optional(),
  dueAt: z.string().max(60).optional(),
  priority: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  projectId: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  toggleCompletedExternalId: z.string().trim().min(1).max(120).optional(),
});

export const approvalDecideSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(1000).optional(),
});

export const emailIngestSchema = z.object({
  messageId: z.string().trim().min(1).max(240).optional(),
  threadId: z.string().trim().max(240).optional(),
  inReplyTo: z.string().trim().max(240).optional(),
  references: z.array(z.string().trim().max(240)).max(30).optional(),
  sender: z.string().trim().min(3).max(240),
  subject: z.string().trim().min(1).max(400),
  body: z.string().trim().min(1).max(50_000),
  receivedAt: z.string().min(10).max(60).optional(),
  sourceChannel: z.enum(['ui', 'n8n', 'imap', 'api']).optional(),
  rawLlmJsonOverride: z.string().max(20_000).optional(),
});

export const aiProposalDecideSchema = z.object({
  decision: z.enum(['accepted', 'rejected']),
});

export const settingsPatchSchema = z
  .object({
    aiOperatingMode: z.enum(['LOCAL_ONLY', 'HYBRID', 'CLOUD']).optional(),
    aiWritesEnabled: z.boolean().optional(),
    shadowModeEnabled: z.boolean().optional(),
    autoApplyLowRiskUpdates: z.boolean().optional(),
    ollamaOnline: z.boolean().optional(),
    vikunjaOnline: z.boolean().optional(),
    ollamaBaseUrl: httpUrlSchema.optional(),
    preferredStage1Model: z.string().trim().min(1).max(120).optional(),
    preferredStage2Model: z.string().trim().min(1).max(120).optional(),
    cloudBaseUrl: httpUrlSchema.optional(),
    cloudModel: z.string().trim().min(1).max(120).optional(),
    vikunjaBaseUrl: httpUrlSchema.optional(),
    vikunjaDefaultProjectId: z.number().int().min(1).max(1_000_000).optional(),
    paperlessBaseUrl: httpUrlSchema.or(z.literal('')).optional(),
    immodockBaseUrl: httpUrlSchema.or(z.literal('')).optional(),
    telegramChatId: z.string().trim().max(80).optional(),
    githubDefaultRepo: z.string().trim().max(200).optional(),
    eveningBriefingTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    timezone: z.string().trim().min(2).max(60).optional(),
    quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    hiddenNavModules: z.array(z.string().trim().max(60)).max(30).optional(),
  })
  .strict();

export const createProjectSchema = z.object({
  title: z.string().trim().min(1).max(200),
  templateType: z.enum(['book', 'software', 'website', 'youtube', 'real_estate', 'renovation', 'personal']).default('personal'),
  description: z.string().trim().max(3000).default(''),
  githubRepo: z.string().trim().max(300).optional(),
});

export const updateMilestoneSchema = z.object({
  completed: z.boolean(),
  proofReference: z.string().trim().max(400).optional(),
  verifiedByHuman: z.boolean().optional(),
});

export const goalProgressSchema = z.object({
  periodKey: z.string().trim().min(1).max(40),
  delta: z.number().min(-1000).max(10000),
  note: z.string().trim().max(500).optional(),
});

export const mcpCallSchema = z.object({
  toolName: z.string().trim().min(1).max(80),
  args: z.record(z.string(), z.unknown()).default({}),
});

export const restoreBackupSchema = z.object({
  rawJson: z.string().min(10).max(20_000_000),
});

// ============================================================================
// V0.3 Standalone Schemas (IMAP/SMTP, Scheduler, Work Orders, Direct Adapters)
// ============================================================================

const hostStringSchema = z
  .string()
  .trim()
  .min(2)
  .max(255)
  .regex(/^[a-zA-Z0-9._:-]+$/, 'Ungültiger Hostname.');

export const createMailAccountSchema = z.object({
  name: z.string().trim().min(2).max(120),
  providerPreset: z.enum(['icloud', 'standard_imap']).default('standard_imap'),
  emailAddress: z.string().trim().email('Gültige E-Mail-Adresse erforderlich.').max(200),
  username: z.string().trim().min(1).max(200),
  imapHost: hostStringSchema,
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapTls: z.boolean().default(true),
  smtpEnabled: z.boolean().default(false),
  smtpHost: hostStringSchema.optional(),
  smtpPort: z.number().int().min(1).max(65535).optional(),
  smtpTls: z.boolean().default(true),
  smtpFrom: z.string().trim().email().max(200).optional(),
  password: z.string().min(1).max(256).optional(),
  secretEnvRef: z
    .string()
    .trim()
    .regex(/^[A-Z][A-Z0-9_]{2,63}$/, 'Secret-Name muss z. B. MAIL_SECRET_ICLOUD entsprechen.')
    .optional(),
  folders: z.array(z.string().trim().min(1).max(120)).min(1).max(30).default(['INBOX']),
  syncIntervalMinutes: z.number().int().min(1).max(1440).default(5),
  idleEnabled: z.boolean().default(true),
  initialSyncSince: z.string().min(10).max(60).optional(),
  readOnlyMode: z.boolean().default(true),
  enabled: z.boolean().default(true),
});

export const updateMailAccountSchema = createMailAccountSchema.partial();

export const rotateMailSecretSchema = z.object({
  newPassword: z.string().min(1).max(256).optional(),
});

export const testMailConnectionSchema = z.object({
  imapHost: hostStringSchema,
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapTls: z.boolean().default(true),
  username: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(256),
  smtpHost: hostStringSchema.optional(),
  smtpPort: z.number().int().min(1).max(65535).optional(),
  smtpTls: z.boolean().optional(),
});

export const draftOutboundEmailSchema = z.object({
  accountId: z.string().trim().min(1).max(120),
  caseId: z.string().trim().min(1).max(120).optional(),
  toAddresses: z.array(z.string().trim().email()).min(1).max(20),
  ccAddresses: z.array(z.string().trim().email()).max(20).optional(),
  subject: z.string().trim().min(1).max(300),
  bodyText: z.string().trim().min(1).max(40_000),
  inReplyTo: z.string().trim().max(240).optional(),
  references: z.array(z.string().trim().max(240)).max(20).optional(),
  autoSendRuleId: z.string().trim().max(120).optional(),
});

export const updateAutomationSchema = z.object({
  enabled: z.boolean().optional(),
  intervalMinutes: z.number().int().min(1).max(10_080).optional(),
  timeOfDayBerlin: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  dayOfWeekBerlin: z.number().int().min(0).max(6).optional(),
  catchUpMissed: z.boolean().optional(),
});

export const createWorkOrderSchema = z.object({
  caseId: z.string().trim().min(1).max(120).optional(),
  caseNumber: z.string().trim().max(60).optional(),
  title: z.string().trim().min(2).max(240),
  description: z.string().trim().min(2).max(4000),
  sourceRefs: z.array(z.string().trim().max(240)).max(30).optional(),
  allowedTools: z.array(z.string().trim().max(80)).max(30).optional(),
  permissionScope: z.enum(['readonly', 'tier1_only', 'tier2_with_approval']).default('tier1_only'),
  priority: urgencyEnum.default('Normal'),
  dueAt: z.string().min(10).max(60).optional(),
  idempotencyKey: z.string().trim().max(160).optional(),
});

export const claimWorkOrderSchema = z.object({
  leaseOwner: z.string().trim().min(2).max(120).optional(),
  leaseDurationMs: z.number().int().min(10_000).max(3_600_000).optional(),
  specificWorkOrderId: z.string().trim().max(120).optional(),
});

export const completeWorkOrderSchema = z.object({
  leaseOwner: z.string().trim().max(120).optional(),
  status: z.enum(['completed', 'awaiting_approval', 'failed']).default('completed'),
  result: z.record(z.string(), z.unknown()).default({}),
  evidence: z
    .array(
      z.object({
        type: z.string().trim().min(1).max(60),
        ref: z.string().trim().min(1).max(240),
        summary: z.string().trim().min(1).max(500),
      })
    )
    .max(20)
    .optional(),
  approvalId: z.string().trim().max(120).optional(),
  approvalStatus: z.enum(['not_required', 'pending', 'approved', 'rejected']).optional(),
});

