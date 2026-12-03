import React, { useState, useMemo, useEffect, useRef } from 'react';
import * as XLSX from 'xlsx';
import { useApp } from '../../context/AppContext';
import {
  BEEM_SENDERS,
  PROJECT_COLORS,
  BeemSender,
  Project,
  ProjectColor,
  ProjectContact,
  MessageTemplate,
  SentMessageRecord,
  SentMessageRecipient,
  SentMessageStatus,
} from '../../types';
import { formatDateTime } from '../../utils/formatters';
import { CloudflareApi } from '../../services/cloudflareApi';
import { sendBulkSms } from '../../services/beemService';
import { downloadProjectContactsPdf } from '../../services/pdfService';
import { SentMessageItem } from './SentMessageItem';
import {
  FolderKanban,
  Plus,
  Search,
  X,
  Users,
  Edit2,
  Trash2,
  Download,
  MessageSquare,
  Send,
  AlertTriangle,
  Loader2,
  RefreshCw,
  FileDown,
  FileSpreadsheet,
  Upload,
  Check,
  ArrowLeft,
  Bookmark,
  History,
  Save,
  Sparkles,
  ChevronDown,
} from 'lucide-react';

const PROJECTS_STORAGE_KEY = 'diocres_projects_v1';
const UNSYNCED_PROJECTS_KEY = 'diocres_unsynced_projects_v1';
const SYNCED_PROJECTS_KEY = 'diocres_synced_projects_v1';
const TEMPLATES_STORAGE_KEY = 'diocres_message_templates_v1';
const SENT_MESSAGES_STORAGE_KEY = 'diocres_sent_messages_v1';
const LEGACY_SCHEDULED_KEY = 'diocres_scheduled_messages_v1';

// Pagination limits
const PROJECTS_INITIAL = 6;
const PROJECTS_STEP = 6;
const CONTACTS_INITIAL = 10;
const CONTACTS_STEP = 10;
const MESSAGES_INITIAL = 6;
const MESSAGES_STEP = 5;

const loadLocalJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

const preserveMessageArrangement = (raw: string): string =>
  String(raw || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');

const genId = (prefix: string) =>
  `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const loadInitialSentMessages = (): SentMessageRecord[] => {
  const existing = loadLocalJson<SentMessageRecord[]>(SENT_MESSAGES_STORAGE_KEY, []);
  if (existing.length > 0) return existing;

  const legacy = loadLocalJson<any[]>(LEGACY_SCHEDULED_KEY, []);
  if (!Array.isArray(legacy) || legacy.length === 0) return [];

  return legacy
    .filter(item => item && (item.status === 'SENT' || item.status === 'PARTIAL' || item.status === 'FAILED'))
    .map(item => {
      const recipients: SentMessageRecipient[] = Array.isArray(item.results)
        ? item.results.map((r: any) => ({
            contactId: String(r.contactId || ''),
            name: String(r.name || ''),
            phone: String(r.phone || ''),
            success: Boolean(r.success ?? r.ok),
            error: r.error,
          }))
        : [];
      const total = item.stats?.total ?? recipients.length;
      const sent = item.stats?.sent ?? recipients.filter(r => r.success).length;
      const failed = item.stats?.failed ?? Math.max(0, total - sent);
      const status: SentMessageStatus =
        failed === 0 && total > 0 ? 'SENT' : sent === 0 ? 'FAILED' : 'PARTIAL';

      return {
        id: String(item.id || genId('sent')),
        projectId: String(item.projectId || ''),
        projectName: String(item.projectName || 'Project'),
        sender: (BEEM_SENDERS as readonly string[]).includes(item.sender)
          ? (item.sender as BeemSender)
          : BEEM_SENDERS[0],
        body: preserveMessageArrangement(String(item.body || '')),
        sentAt: String(item.createdAt || item.scheduledAt || new Date().toISOString()),
        sentBy: item.createdBy,
        status,
        stats: { total, sent, failed },
        recipients,
      };
    });
};

const COLOR_MAP: Record<
  ProjectColor,
  {
    dot: string;
    border: string;
    bg: string;
    text: string;
    ring: string;
    label: string;
  }
> = {
  emerald: {
    dot: 'bg-emerald-400',
    border: 'border-emerald-500/40',
    bg: 'bg-emerald-500/10',
    text: 'text-emerald-400',
    ring: 'ring-emerald-500/40',
    label: 'Emerald',
  },
  blue: {
    dot: 'bg-blue-400',
    border: 'border-blue-500/40',
    bg: 'bg-blue-500/10',
    text: 'text-blue-400',
    ring: 'ring-blue-500/40',
    label: 'Blue',
  },
  amber: {
    dot: 'bg-amber-400',
    border: 'border-amber-500/40',
    bg: 'bg-amber-500/10',
    text: 'text-amber-400',
    ring: 'ring-amber-500/40',
    label: 'Amber',
  },
  violet: {
    dot: 'bg-violet-400',
    border: 'border-violet-500/40',
    bg: 'bg-violet-500/10',
    text: 'text-violet-400',
    ring: 'ring-violet-500/40',
    label: 'Violet',
  },
  rose: {
    dot: 'bg-rose-400',
    border: 'border-rose-500/40',
    bg: 'bg-rose-500/10',
    text: 'text-rose-400',
    ring: 'ring-rose-500/40',
    label: 'Rose',
  },
  cyan: {
    dot: 'bg-cyan-400',
    border: 'border-cyan-500/40',
    bg: 'bg-cyan-500/10',
    text: 'text-cyan-400',
    ring: 'ring-cyan-500/40',
    label: 'Cyan',
  },
};

const normalizePhone = (value: string): string => {
  let v = String(value || '').trim().replace(/[^\d+]/g, '');
  if (!v) return '';
  if (v.startsWith('+')) v = v.slice(1);
  if (v.startsWith('00')) v = v.slice(2);
  if (v.startsWith('0')) v = '255' + v.slice(1);
  if (!v.startsWith('255')) v = '255' + v;
  return v;
};

const formatPhoneDisplay = (p: string) => {
  const n = normalizePhone(p);
  if (n.startsWith('255') && n.length === 12) {
    return `0${n.slice(3, 6)} ${n.slice(6, 9)} ${n.slice(9)}`;
  }
  return p;
};

const validatePhone = (p: string) => {
  const n = normalizePhone(p);
  return n.length === 12 && n.startsWith('255');
};

type ActiveView =
  | { type: 'home'; tab: 'projects' | 'messages'; messagesSubTab: 'saved' | 'sent' }
  | { type: 'project_form'; editingProjectId?: string; returnTo: ActiveView }
  | { type: 'project_detail'; projectId: string; subTab: 'contacts' | 'sent' }
  | {
      type: 'message_composer';
      mode: 'create_message' | 'edit_message' | 'compose_send' | 'edit_and_resend';
      projectId?: string;
      templateId?: string;
      sourceSentMessageId?: string;
      returnTo: ActiveView;
    };

type ConfirmDialogState =
  | { kind: 'project'; project: Project }
  | { kind: 'contact'; projectId: string; contact: ProjectContact }
  | { kind: 'template'; template: MessageTemplate }
  | { kind: 'sent_message'; record: SentMessageRecord }
  | null;

interface ImportRowPreview {
  rowNum: number;
  name: string;
  phone: string;
  normalizedPhone: string;
  notes?: string;
  status: 'READY' | 'DUPLICATE' | 'INVALID';
  reason?: string;
}

export const Projects: React.FC = () => {
  const { currentUser, dbState, addToast, logout } = useApp();

  // Persisted state
  const [projects, setProjects] = useState<Project[]>(() =>
    loadLocalJson<Project[]>(PROJECTS_STORAGE_KEY, [])
  );
  const [unsyncedProjectIds, setUnsyncedProjectIds] = useState<string[]>(() =>
    loadLocalJson<string[]>(UNSYNCED_PROJECTS_KEY, [])
  );
  const [templates, setTemplates] = useState<MessageTemplate[]>(() =>
    loadLocalJson<MessageTemplate[]>(TEMPLATES_STORAGE_KEY, [])
  );
  const [sentMessages, setSentMessages] = useState<SentMessageRecord[]>(() =>
    loadInitialSentMessages()
  );

  // Full-page flat view routing
  const [view, setView] = useState<ActiveView>({
    type: 'home',
    tab: 'projects',
    messagesSubTab: 'saved',
  });

  // Sync & loading states
  const [loadingData, setLoadingData] = useState(false);
  const [savingProject, setSavingProject] = useState(false);
  const [savingContact, setSavingContact] = useState(false);
  const [syncingUnsynced, setSyncingUnsynced] = useState(false);
  const [authSyncNeeded, setAuthSyncNeeded] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Search & filters
  const [projectSearch, setProjectSearch] = useState('');
  const [contactSearch, setContactSearch] = useState('');
  const [templateSearch, setTemplateSearch] = useState('');
  const [sentSearch, setSentSearch] = useState('');
  const [sentProjectFilter, setSentProjectFilter] = useState<string>('ALL');
  const [sentStatusFilter, setSentStatusFilter] = useState<'ALL' | 'FAILED_ONLY' | 'DELIVERED'>('ALL');
  const [projectSentFilter, setProjectSentFilter] = useState<'ALL' | 'FAILED_ONLY' | 'DELIVERED'>('ALL');

  // Pagination ("See More") visible counts
  const [visibleProjectsCount, setVisibleProjectsCount] = useState(PROJECTS_INITIAL);
  const [visibleContactsCount, setVisibleContactsCount] = useState(CONTACTS_INITIAL);
  const [visibleTemplatesCount, setVisibleTemplatesCount] = useState(MESSAGES_INITIAL);
  const [visibleSentCount, setVisibleSentCount] = useState(MESSAGES_INITIAL);
  const [visibleProjectSentCount, setVisibleProjectSentCount] = useState(MESSAGES_INITIAL);

  // Reset pagination when filters/search change
  useEffect(() => {
    setVisibleProjectsCount(PROJECTS_INITIAL);
  }, [projectSearch]);

  useEffect(() => {
    setVisibleContactsCount(CONTACTS_INITIAL);
  }, [contactSearch, view.type === 'project_detail' ? view.projectId : '']);

  useEffect(() => {
    setVisibleTemplatesCount(MESSAGES_INITIAL);
  }, [templateSearch]);

  useEffect(() => {
    setVisibleSentCount(MESSAGES_INITIAL);
  }, [sentSearch, sentProjectFilter, sentStatusFilter]);

  useEffect(() => {
    setVisibleProjectSentCount(MESSAGES_INITIAL);
  }, [projectSentFilter, view.type === 'project_detail' ? view.projectId : '']);

  // Create/Edit Project form state
  const [formProjectName, setFormProjectName] = useState('');
  const [formProjectDesc, setFormProjectDesc] = useState('');
  const [formProjectColor, setFormProjectColor] = useState<ProjectColor>('emerald');

  // Inline Contact form state
  const [contactFormOpen, setContactFormOpen] = useState(false);
  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [formContactName, setFormContactName] = useState('');
  const [formContactPhone, setFormContactPhone] = useState('');
  const [formContactNotes, setFormContactNotes] = useState('');

  // Inline Excel Import Preview state
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const [importFileName, setImportFileName] = useState('');
  const [importRows, setImportRows] = useState<ImportRowPreview[]>([]);
  const [showImportPreview, setShowImportPreview] = useState(false);
  const [isImportingContacts, setIsImportingContacts] = useState(false);

  // Message Composer state
  const [msgTitle, setMsgTitle] = useState('');
  const [msgProjectId, setMsgProjectId] = useState('');
  const [msgSender, setMsgSender] = useState<BeemSender>(BEEM_SENDERS[0]);
  const [msgBody, setMsgBody] = useState('');
  const [isSendingNow, setIsSendingNow] = useState(false);
  const [composerResultRecordId, setComposerResultRecordId] = useState<string | null>(null);

  // Per-sent-message retry state
  const [resendingMessageId, setResendingMessageId] = useState<string | null>(null);

  // Delete confirmation dialog
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>(null);

  // Persist local mirrors
  useEffect(() => {
    try {
      localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects));
    } catch {
      /* ignore */
    }
  }, [projects]);

  useEffect(() => {
    try {
      localStorage.setItem(UNSYNCED_PROJECTS_KEY, JSON.stringify(unsyncedProjectIds));
    } catch {
      /* ignore */
    }
  }, [unsyncedProjectIds]);

  useEffect(() => {
    try {
      localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
    } catch {
      /* ignore */
    }
  }, [templates]);

  useEffect(() => {
    try {
      localStorage.setItem(SENT_MESSAGES_STORAGE_KEY, JSON.stringify(sentMessages));
    } catch {
      /* ignore */
    }
  }, [sentMessages]);

  const markProjectUnsynced = (id: string) => {
    setUnsyncedProjectIds(prev => (prev.includes(id) ? prev : [...prev, id]));
  };

  const unmarkProjectUnsynced = (id: string) => {
    setUnsyncedProjectIds(prev => prev.filter(x => x !== id));
  };

  const recordSyncedIds = (ids: string[]) => {
    try {
      const existing = loadLocalJson<string[]>(SYNCED_PROJECTS_KEY, []);
      const merged = Array.from(new Set([...existing, ...ids]));
      localStorage.setItem(SYNCED_PROJECTS_KEY, JSON.stringify(merged));
    } catch {
      /* ignore */
    }
  };

  const isAuthErr = (err: any) =>
    err?.status === 401 ||
    String(err?.message || '').toLowerCase().includes('authentication required') ||
    String(err?.message || '').toLowerCase().includes('unauthorized');

  const pushLocalProjectToDb = async (localProject: Project): Promise<Project> => {
    const createRes = await CloudflareApi.createProject({
      id: localProject.id,
      name: localProject.name,
      description: localProject.description,
      color: localProject.color,
      createdBy: localProject.createdBy || currentUser?.id,
    });

    if (!createRes?.success || !createRes.project) {
      throw new Error('Server did not return created project');
    }

    const serverProj: Project = {
      ...createRes.project,
      contacts: Array.isArray(createRes.project.contacts) ? createRes.project.contacts : [],
    };

    const existingPhones = new Set(serverProj.contacts.map(c => normalizePhone(c.phone)));
    const addedContacts: ProjectContact[] = [...serverProj.contacts];

    for (const c of localProject.contacts || []) {
      const norm = normalizePhone(c.phone);
      if (!validatePhone(norm) || existingPhones.has(norm)) continue;
      try {
        const cRes = await CloudflareApi.addProjectContact(serverProj.id, {
          id: c.id,
          name: c.name,
          phone: norm,
          notes: c.notes,
          createdBy: currentUser?.id,
        });
        if (cRes?.success && cRes.contact) {
          addedContacts.push(cRes.contact);
          existingPhones.add(norm);
        }
      } catch (err: any) {
        if (err?.status !== 409) throw err;
      }
    }

    const finalProject: Project = { ...serverProj, contacts: addedContacts };
    setProjects(prev => prev.map(p => (p.id === localProject.id ? finalProject : p)));
    setView(prev =>
      prev.type === 'project_detail' && prev.projectId === localProject.id
        ? { ...prev, projectId: finalProject.id }
        : prev
    );
    unmarkProjectUnsynced(localProject.id);
    recordSyncedIds([finalProject.id]);
    return finalProject;
  };

  const fetchProjectsFromCloud = async (showToast = false) => {
    setLoadingData(true);
    setSyncError(null);
    try {
      if (!CloudflareApi.getToken()) {
        setAuthSyncNeeded(true);
        setSyncError('Cloud database session missing. Sign out and sign in again to sync projects.');
        return;
      }

      const res = await CloudflareApi.getProjects();
      if (res?.success && Array.isArray(res.projects)) {
        setAuthSyncNeeded(false);
        setSyncError(null);
        const cloudProjects: Project[] = res.projects;
        const cloudIds = new Set(cloudProjects.map(p => p.id));
        const previouslySyncedIds = new Set(loadLocalJson<string[]>(SYNCED_PROJECTS_KEY, []));
        const currentLocal = loadLocalJson<Project[]>(PROJECTS_STORAGE_KEY, []);
        const currentUnsynced = new Set(loadLocalJson<string[]>(UNSYNCED_PROJECTS_KEY, []));

        const localOnly = currentLocal.filter(
          p => !cloudIds.has(p.id) && (currentUnsynced.has(p.id) || !previouslySyncedIds.has(p.id))
        );

        setUnsyncedProjectIds(localOnly.map(p => p.id));
        recordSyncedIds(cloudProjects.map(p => p.id));
        setProjects([...localOnly, ...cloudProjects]);

        if (localOnly.length > 0) {
          let pushed = 0;
          for (const lp of localOnly) {
            try {
              await pushLocalProjectToDb(lp);
              pushed++;
            } catch {
              /* keep marked unsynced */
            }
          }
          if (pushed > 0) {
            addToast({
              type: 'success',
              title: `${pushed} local project${pushed > 1 ? 's' : ''} synced to database`,
            });
          }
        } else if (showToast) {
          addToast({ type: 'success', title: 'Projects synced from database' });
        }
      }
    } catch (err: any) {
      if (isAuthErr(err)) {
        setAuthSyncNeeded(true);
        setSyncError('Authentication required to sync projects with database. Please sign out and sign in again.');
      } else {
        setSyncError(err?.message || 'Could not reach database.');
      }
      if (showToast) {
        addToast({
          type: 'error',
          title: 'Database sync failed',
          description: err?.message || 'Could not load projects from database.',
        });
      }
    } finally {
      setLoadingData(false);
    }
  };

  const handleSyncAllUnsynced = async () => {
    if (unsyncedProjectIds.length === 0) {
      await fetchProjectsFromCloud(true);
      return;
    }
    setSyncingUnsynced(true);
    let pushed = 0;
    let lastErr = '';
    const toPush = projects.filter(p => unsyncedProjectIds.includes(p.id));
    for (const lp of toPush) {
      try {
        await pushLocalProjectToDb(lp);
        pushed++;
      } catch (err: any) {
        lastErr = err?.message || 'Sync error';
        if (isAuthErr(err)) {
          setAuthSyncNeeded(true);
          break;
        }
      }
    }
    setSyncingUnsynced(false);
    if (pushed > 0) {
      setSyncError(null);
      addToast({ type: 'success', title: `Synced ${pushed}/${toPush.length} project(s) to database` });
    }
    if (lastErr) {
      setSyncError(lastErr);
      addToast({ type: 'error', title: 'Some projects failed to sync', description: lastErr });
    }
  };

  useEffect(() => {
    fetchProjectsFromCloud(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Derived active entities
  const activeProject = useMemo(() => {
    if (view.type === 'project_detail') {
      return projects.find(p => p.id === view.projectId) || null;
    }
    if (view.type === 'project_form' && view.editingProjectId) {
      return projects.find(p => p.id === view.editingProjectId) || null;
    }
    return null;
  }, [projects, view]);

  const composerTargetProject = useMemo(
    () => projects.find(p => p.id === msgProjectId) || null,
    [projects, msgProjectId]
  );

  const composerResultRecord = useMemo(
    () =>
      composerResultRecordId
        ? sentMessages.find(m => m.id === composerResultRecordId) || null
        : null,
    [sentMessages, composerResultRecordId]
  );

  const sentStatsByProject = useMemo(() => {
    const map = new Map<string, { messageCount: number; totalFailed: number }>();
    for (const msg of sentMessages) {
      const current = map.get(msg.projectId) || { messageCount: 0, totalFailed: 0 };
      current.messageCount += 1;
      current.totalFailed += msg.stats.failed;
      map.set(msg.projectId, current);
    }
    return map;
  }, [sentMessages]);

  const summaryStats = useMemo(() => {
    const totalContacts = projects.reduce((sum, p) => sum + p.contacts.length, 0);
    const totalFailed = sentMessages.reduce((sum, m) => sum + m.stats.failed, 0);
    return {
      totalProjects: projects.length,
      totalContacts,
      totalSentMessages: sentMessages.length,
      totalSavedMessages: templates.length,
      totalFailed,
    };
  }, [projects, sentMessages, templates]);

  // Filtered lists
  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      p =>
        p.name.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        p.contacts.some(c => c.name.toLowerCase().includes(q) || c.phone.includes(q))
    );
  }, [projects, projectSearch]);

  const filteredTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      t =>
        t.title.toLowerCase().includes(q) ||
        t.body.toLowerCase().includes(q) ||
        t.sender.toLowerCase().includes(q)
    );
  }, [templates, templateSearch]);

  const filteredSentMessages = useMemo(() => {
    const q = sentSearch.trim().toLowerCase();
    return sentMessages.filter(m => {
      if (sentProjectFilter !== 'ALL' && m.projectId !== sentProjectFilter) return false;
      if (sentStatusFilter === 'FAILED_ONLY' && m.stats.failed === 0) return false;
      if (sentStatusFilter === 'DELIVERED' && m.stats.failed > 0) return false;
      if (!q) return true;
      return (
        m.projectName.toLowerCase().includes(q) ||
        m.body.toLowerCase().includes(q) ||
        m.sender.toLowerCase().includes(q) ||
        m.recipients.some(
          r => r.name.toLowerCase().includes(q) || r.phone.toLowerCase().includes(q)
        )
      );
    });
  }, [sentMessages, sentProjectFilter, sentStatusFilter, sentSearch]);

  const activeProjectSentMessages = useMemo(() => {
    if (!activeProject) return [];
    return sentMessages.filter(m => {
      if (m.projectId !== activeProject.id) return false;
      if (projectSentFilter === 'FAILED_ONLY' && m.stats.failed === 0) return false;
      if (projectSentFilter === 'DELIVERED' && m.stats.failed > 0) return false;
      return true;
    });
  }, [activeProject, sentMessages, projectSentFilter]);

  const filteredProjectContacts = useMemo(() => {
    if (!activeProject) return [];
    const q = contactSearch.trim().toLowerCase();
    if (!q) return activeProject.contacts;
    return activeProject.contacts.filter(
      c =>
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.notes || '').toLowerCase().includes(q)
    );
  }, [activeProject, contactSearch]);

  // Paginated slices
  const visibleProjects = useMemo(
    () => filteredProjects.slice(0, visibleProjectsCount),
    [filteredProjects, visibleProjectsCount]
  );
  const visibleProjectContacts = useMemo(
    () => filteredProjectContacts.slice(0, visibleContactsCount),
    [filteredProjectContacts, visibleContactsCount]
  );
  const visibleTemplates = useMemo(
    () => filteredTemplates.slice(0, visibleTemplatesCount),
    [filteredTemplates, visibleTemplatesCount]
  );
  const visibleSentMessages = useMemo(
    () => filteredSentMessages.slice(0, visibleSentCount),
    [filteredSentMessages, visibleSentCount]
  );
  const visibleProjectSentMessages = useMemo(
    () => activeProjectSentMessages.slice(0, visibleProjectSentCount),
    [activeProjectSentMessages, visibleProjectSentCount]
  );

  // ─── Navigation Helpers ──────────────────────────────────
  const openCreateProjectPage = (returnTo: ActiveView = view) => {
    setFormProjectName('');
    setFormProjectDesc('');
    setFormProjectColor('emerald');
    setView({ type: 'project_form', returnTo });
  };

  const openEditProjectPage = (project: Project, returnTo: ActiveView = view) => {
    setFormProjectName(project.name);
    setFormProjectDesc(project.description || '');
    setFormProjectColor(project.color);
    setView({ type: 'project_form', editingProjectId: project.id, returnTo });
  };

  const openProjectWorkspace = (projectId: string, subTab: 'contacts' | 'sent' = 'contacts') => {
    setContactSearch('');
    setContactFormOpen(false);
    setEditingContactId(null);
    setShowImportPreview(false);
    setImportRows([]);
    setProjectSentFilter('ALL');
    setVisibleContactsCount(CONTACTS_INITIAL);
    setVisibleProjectSentCount(MESSAGES_INITIAL);
    setView({ type: 'project_detail', projectId, subTab });
  };

  const openCreateMessagePage = (returnTo: ActiveView = view) => {
    setMsgTitle('');
    setMsgProjectId(projects[0]?.id || '');
    setMsgSender(BEEM_SENDERS[0]);
    setMsgBody('');
    setComposerResultRecordId(null);
    setView({
      type: 'message_composer',
      mode: 'create_message',
      returnTo,
    });
  };

  const openEditMessagePage = (template: MessageTemplate, returnTo: ActiveView = view) => {
    setMsgTitle(template.title);
    setMsgProjectId(projects[0]?.id || '');
    setMsgSender(template.sender);
    setMsgBody(template.body);
    setComposerResultRecordId(null);
    setView({
      type: 'message_composer',
      mode: 'edit_message',
      templateId: template.id,
      returnTo,
    });
  };

  const openSendToProjectPage = (
    project: Project,
    prefill?: { title?: string; sender?: BeemSender; body?: string },
    returnTo: ActiveView = view
  ) => {
    setMsgTitle(prefill?.title || '');
    setMsgProjectId(project.id);
    setMsgSender(prefill?.sender || BEEM_SENDERS[0]);
    setMsgBody(prefill?.body || '');
    setComposerResultRecordId(null);
    setView({
      type: 'message_composer',
      mode: 'compose_send',
      projectId: project.id,
      returnTo,
    });
  };

  const openEditAndResendSentMessage = (record: SentMessageRecord, returnTo: ActiveView = view) => {
    setMsgTitle(`Resend: ${record.projectName}`);
    const exists = projects.some(p => p.id === record.projectId);
    setMsgProjectId(exists ? record.projectId : projects[0]?.id || '');
    setMsgSender(record.sender);
    setMsgBody(record.body);
    setComposerResultRecordId(null);
    setView({
      type: 'message_composer',
      mode: 'edit_and_resend',
      projectId: exists ? record.projectId : projects[0]?.id,
      sourceSentMessageId: record.id,
      returnTo,
    });
  };

  // ─── Project CRUD ────────────────────────────────────────
  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || savingProject || view.type !== 'project_form') return;
    if (!formProjectName.trim()) {
      addToast({ type: 'error', title: 'Project name is required' });
      return;
    }

    const name = formProjectName.trim();
    const description = formProjectDesc.trim() || undefined;
    const editingProject = view.editingProjectId
      ? projects.find(p => p.id === view.editingProjectId) || null
      : null;

    setSavingProject(true);
    try {
      if (editingProject) {
        const updatedLocal: Project = {
          ...editingProject,
          name,
          description,
          color: formProjectColor,
          updatedAt: new Date().toISOString(),
        };

        try {
          const res = await CloudflareApi.updateProject(editingProject.id, {
            name,
            description,
            color: formProjectColor,
          });
          if (res?.success && res.project) {
            setProjects(prev => prev.map(p => (p.id === editingProject.id ? res.project : p)));
            unmarkProjectUnsynced(editingProject.id);
            recordSyncedIds([res.project.id]);
            setAuthSyncNeeded(false);
            setSyncError(null);
            addToast({ type: 'success', title: 'Project updated' });
          } else {
            throw new Error('Failed to update project in database');
          }
        } catch (err: any) {
          if (err?.status === 404) {
            try {
              await pushLocalProjectToDb(updatedLocal);
              setAuthSyncNeeded(false);
              setSyncError(null);
              addToast({ type: 'success', title: 'Project saved to database' });
            } catch (pushErr: any) {
              setProjects(prev => prev.map(p => (p.id === editingProject.id ? updatedLocal : p)));
              markProjectUnsynced(editingProject.id);
              if (isAuthErr(pushErr)) setAuthSyncNeeded(true);
              setSyncError(pushErr?.message || 'Database save failed');
              addToast({
                type: 'error',
                title: 'Saved locally — database sync failed',
                description: pushErr?.message || 'Could not reach database.',
              });
            }
          } else {
            setProjects(prev => prev.map(p => (p.id === editingProject.id ? updatedLocal : p)));
            markProjectUnsynced(editingProject.id);
            if (isAuthErr(err)) setAuthSyncNeeded(true);
            setSyncError(err?.message || 'Database update failed');
            addToast({
              type: 'error',
              title: 'Saved locally — database update failed',
              description: err?.message || 'Could not update project in database.',
            });
          }
        }
        setSentMessages(prev =>
          prev.map(m => (m.projectId === editingProject.id ? { ...m, projectName: name } : m))
        );
        setView(view.returnTo);
      } else {
        const now = new Date().toISOString();
        const newId = genId('proj');
        const newLocal: Project = {
          id: newId,
          name,
          description,
          color: formProjectColor,
          contacts: [],
          createdAt: now,
          updatedAt: now,
          createdBy: currentUser.id,
        };

        let createdProjectId = newId;
        try {
          const res = await CloudflareApi.createProject({
            id: newId,
            name,
            description,
            color: formProjectColor,
            createdBy: currentUser.id,
          });
          if (res?.success && res.project) {
            const serverProject: Project = {
              ...res.project,
              contacts: Array.isArray(res.project.contacts) ? res.project.contacts : [],
            };
            createdProjectId = serverProject.id;
            setProjects(prev => [serverProject, ...prev]);
            unmarkProjectUnsynced(newId);
            recordSyncedIds([serverProject.id]);
            setAuthSyncNeeded(false);
            setSyncError(null);
            addToast({ type: 'success', title: 'Project created' });
          } else {
            throw new Error('Failed to create project in database');
          }
        } catch (err: any) {
          setProjects(prev => [newLocal, ...prev]);
          markProjectUnsynced(newId);
          if (isAuthErr(err)) setAuthSyncNeeded(true);
          setSyncError(err?.message || 'Database save failed');
          addToast({
            type: 'error',
            title: 'Project saved locally — database sync failed',
            description: err?.message || 'Sign out and sign in again to sync to database.',
          });
        }
        openProjectWorkspace(createdProjectId, 'contacts');
      }
    } finally {
      setSavingProject(false);
    }
  };

  const executeDeleteProject = async (project: Project) => {
    try {
      await CloudflareApi.deleteProject(project.id);
      setAuthSyncNeeded(false);
      setSyncError(null);
      addToast({ type: 'success', title: 'Project deleted' });
    } catch (err: any) {
      if (isAuthErr(err)) setAuthSyncNeeded(true);
      addToast({
        type: 'info',
        title: 'Removed locally',
        description: err?.message || 'Database delete failed.',
      });
    }
    setProjects(prev => prev.filter(p => p.id !== project.id));
    unmarkProjectUnsynced(project.id);
    if (view.type === 'project_detail' && view.projectId === project.id) {
      setView({ type: 'home', tab: 'projects', messagesSubTab: 'saved' });
    }
    setConfirmDialog(null);
  };

  // ─── Contacts CRUD ───────────────────────────────────────
  const openAddContactForm = () => {
    setEditingContactId(null);
    setFormContactName('');
    setFormContactPhone('');
    setFormContactNotes('');
    setContactFormOpen(true);
  };

  const openEditContactForm = (contact: ProjectContact) => {
    setEditingContactId(contact.id);
    setFormContactName(contact.name);
    setFormContactPhone(contact.phone);
    setFormContactNotes(contact.notes || '');
    setContactFormOpen(true);
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || savingContact) return;
    if (!formContactName.trim()) {
      addToast({ type: 'error', title: 'Enter contact name' });
      return;
    }
    if (!validatePhone(formContactPhone)) {
      addToast({
        type: 'error',
        title: 'Invalid phone number',
        description: 'Use format 0712345678 or 255712345678.',
      });
      return;
    }

    const normPhone = normalizePhone(formContactPhone);
    const dup = activeProject.contacts.find(
      c => normalizePhone(c.phone) === normPhone && c.id !== editingContactId
    );
    if (dup) {
      addToast({
        type: 'error',
        title: 'Duplicate phone number',
        description: `${dup.name} already uses this number.`,
      });
      return;
    }

    const name = formContactName.trim();
    const notes = formContactNotes.trim() || undefined;
    setSavingContact(true);

    try {
      let targetProject = activeProject;
      if (unsyncedProjectIds.includes(activeProject.id)) {
        try {
          targetProject = await pushLocalProjectToDb(activeProject);
        } catch {
          /* continue locally */
        }
      }

      if (editingContactId) {
        const updatedLocal: ProjectContact = {
          id: editingContactId,
          name,
          phone: normPhone,
          notes,
          createdAt:
            targetProject.contacts.find(c => c.id === editingContactId)?.createdAt ||
            new Date().toISOString(),
        };

        try {
          const res = await CloudflareApi.updateProjectContact(targetProject.id, {
            contactId: editingContactId,
            name,
            phone: normPhone,
            notes,
          });
          if (res?.success && res.contact) {
            setProjects(prev =>
              prev.map(p =>
                p.id === targetProject.id
                  ? {
                      ...p,
                      contacts: p.contacts.map(c => (c.id === editingContactId ? res.contact : c)),
                      updatedAt: new Date().toISOString(),
                    }
                  : p
              )
            );
            addToast({ type: 'success', title: 'Contact updated' });
          } else {
            throw new Error('Failed to update contact');
          }
        } catch (err: any) {
          setProjects(prev =>
            prev.map(p =>
              p.id === targetProject.id
                ? {
                    ...p,
                    contacts: p.contacts.map(c => (c.id === editingContactId ? updatedLocal : c)),
                    updatedAt: new Date().toISOString(),
                  }
                : p
            )
          );
          if (isAuthErr(err)) setAuthSyncNeeded(true);
          addToast({
            type: 'error',
            title: 'Contact updated locally — DB sync failed',
            description: err?.message || 'Could not update contact in database.',
          });
        }
      } else {
        const newContactId = genId('ct');
        const newContact: ProjectContact = {
          id: newContactId,
          name,
          phone: normPhone,
          notes,
          createdAt: new Date().toISOString(),
        };

        try {
          const res = await CloudflareApi.addProjectContact(targetProject.id, {
            id: newContactId,
            name,
            phone: normPhone,
            notes,
            createdBy: currentUser?.id,
          });
          if (res?.success && res.contact) {
            setProjects(prev =>
              prev.map(p =>
                p.id === targetProject.id
                  ? {
                      ...p,
                      contacts: [res.contact, ...p.contacts],
                      updatedAt: new Date().toISOString(),
                    }
                  : p
              )
            );
            addToast({ type: 'success', title: 'Contact added' });
          } else {
            throw new Error('Failed to add contact');
          }
        } catch (err: any) {
          setProjects(prev =>
            prev.map(p =>
              p.id === targetProject.id
                ? {
                    ...p,
                    contacts: [newContact, ...p.contacts],
                    updatedAt: new Date().toISOString(),
                  }
                : p
            )
          );
          markProjectUnsynced(targetProject.id);
          if (isAuthErr(err)) setAuthSyncNeeded(true);
          addToast({
            type: 'error',
            title: 'Contact saved locally — DB sync failed',
            description: err?.message || 'Could not save contact to database.',
          });
        }
      }

      setContactFormOpen(false);
      setEditingContactId(null);
      setFormContactName('');
      setFormContactPhone('');
      setFormContactNotes('');
    } finally {
      setSavingContact(false);
    }
  };

  const executeDeleteContact = async (projectId: string, contact: ProjectContact) => {
    try {
      await CloudflareApi.deleteProjectContact(projectId, contact.id);
      addToast({ type: 'success', title: 'Contact removed' });
    } catch (err: any) {
      if (isAuthErr(err)) setAuthSyncNeeded(true);
      addToast({
        type: 'info',
        title: 'Removed locally',
        description: err?.message || 'Database delete failed.',
      });
    }
    setProjects(prev =>
      prev.map(p =>
        p.id === projectId
          ? {
              ...p,
              contacts: p.contacts.filter(c => c.id !== contact.id),
              updatedAt: new Date().toISOString(),
            }
          : p
      )
    );
    setConfirmDialog(null);
  };

  // ─── Excel Import & Template Download ────────────────────
  const handleDownloadExcelTemplate = () => {
    const sampleData = [
      { Name: 'Juma Bakari', Phone: '0712345678', Notes: 'VIP Customer' },
      { Name: 'Asha Mohamed', Phone: '+255754123456', Notes: 'Wholesale' },
      { Name: 'Peter John', Phone: '255682987654', Notes: '' },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleData);
    ws['!cols'] = [{ wch: 24 }, { wch: 18 }, { wch: 28 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Contacts');
    XLSX.writeFile(wb, 'project_contacts_template.xlsx');
    addToast({
      type: 'success',
      title: 'Excel template downloaded',
      description: 'Fill Name, Phone, and optional Notes, then import.',
    });
  };

  const cellToString = (val: unknown): string => {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') {
      return Number.isFinite(val) ? Math.trunc(val).toString() : '';
    }
    return String(val).trim();
  };

  const handleExcelFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeProject) return;

    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data, { type: 'array', raw: false });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        addToast({ type: 'error', title: 'Empty spreadsheet' });
        return;
      }

      const sheet = workbook.Sheets[firstSheetName];
      const matrix = XLSX.utils
        .sheet_to_json<any[]>(sheet, { header: 1, defval: '' })
        .filter(row => Array.isArray(row) && row.some(cell => cellToString(cell) !== ''));

      if (matrix.length === 0) {
        addToast({ type: 'error', title: 'No data found in file' });
        return;
      }
      if (matrix.length > 5001) {
        addToast({
          type: 'error',
          title: 'Too many rows',
          description: 'Please upload fewer than 5,000 contacts per file.',
        });
        return;
      }

      const NAME_KEYS = ['name', 'jina', 'full name', 'fullname', 'customer', 'mteja', 'contact name', 'person', 'majina'];
      const PHONE_KEYS = ['phone', 'simu', 'namba', 'namba ya simu', 'number', 'phone number', 'mobile', 'tel', 'telephone', 'contact', 'mawasiliano', 'whatsapp'];
      const NOTES_KEYS = ['notes', 'note', 'maelezo', 'comment', 'remarks', 'description', 'kumbukumbu'];

      const firstRowNorm = matrix[0].map(c =>
        cellToString(c).toLowerCase().replace(/[_-]+/g, ' ').trim()
      );
      let nameCol = firstRowNorm.findIndex(h => NAME_KEYS.some(k => h === k || h.includes(k)));
      let phoneCol = firstRowNorm.findIndex(h => PHONE_KEYS.some(k => h === k || h.includes(k)));
      let notesCol = firstRowNorm.findIndex(h => NOTES_KEYS.some(k => h === k || h.includes(k)));

      const hasHeader = nameCol !== -1 || phoneCol !== -1;
      if (!hasHeader) {
        nameCol = 0;
        phoneCol = 1;
        notesCol = matrix[0].length >= 3 ? 2 : -1;
      } else {
        if (nameCol === -1) nameCol = phoneCol === 0 ? 1 : 0;
        if (phoneCol === -1) phoneCol = nameCol === 0 ? 1 : 0;
      }

      const existingPhones = new Set(activeProject.contacts.map(c => normalizePhone(c.phone)));
      const seenInFile = new Set<string>();
      const startIdx = hasHeader ? 1 : 0;
      const parsed: ImportRowPreview[] = [];

      for (let i = startIdx; i < matrix.length; i++) {
        const row = matrix[i];
        const rawName = cellToString(row[nameCol]);
        const rawPhone = cellToString(row[phoneCol]);
        const rawNotes = notesCol >= 0 ? cellToString(row[notesCol]) : '';
        if (!rawName && !rawPhone) continue;
        const normPhone = normalizePhone(rawPhone);

        if (!rawName) {
          parsed.push({
            rowNum: i + 1,
            name: '(No name)',
            phone: rawPhone,
            normalizedPhone: normPhone,
            notes: rawNotes || undefined,
            status: 'INVALID',
            reason: 'Missing name',
          });
          continue;
        }
        if (!validatePhone(rawPhone)) {
          parsed.push({
            rowNum: i + 1,
            name: rawName,
            phone: rawPhone,
            normalizedPhone: normPhone,
            notes: rawNotes || undefined,
            status: 'INVALID',
            reason: 'Invalid phone',
          });
          continue;
        }
        if (existingPhones.has(normPhone)) {
          parsed.push({
            rowNum: i + 1,
            name: rawName,
            phone: rawPhone,
            normalizedPhone: normPhone,
            notes: rawNotes || undefined,
            status: 'DUPLICATE',
            reason: 'Already in project',
          });
          continue;
        }
        if (seenInFile.has(normPhone)) {
          parsed.push({
            rowNum: i + 1,
            name: rawName,
            phone: rawPhone,
            normalizedPhone: normPhone,
            notes: rawNotes || undefined,
            status: 'DUPLICATE',
            reason: 'Duplicate in file',
          });
          continue;
        }

        seenInFile.add(normPhone);
        parsed.push({
          rowNum: i + 1,
          name: rawName,
          phone: rawPhone,
          normalizedPhone: normPhone,
          notes: rawNotes || undefined,
          status: 'READY',
        });
      }

      if (parsed.length === 0) {
        addToast({
          type: 'error',
          title: 'No contacts found',
          description: 'Make sure the file includes Name and Phone columns.',
        });
        return;
      }

      setImportFileName(file.name);
      setImportRows(parsed);
      setShowImportPreview(true);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Could not read Excel file',
        description: err?.message || 'Verify the file is a valid .xlsx, .xls, or .csv file.',
      });
    }
  };

  const handleConfirmExcelImport = async () => {
    if (!activeProject || isImportingContacts) return;
    const readyRows = importRows.filter(r => r.status === 'READY');
    if (readyRows.length === 0) {
      addToast({ type: 'error', title: 'No valid contacts to import' });
      return;
    }

    setIsImportingContacts(true);
    try {
      let targetProject = activeProject;
      if (unsyncedProjectIds.includes(activeProject.id)) {
        try {
          targetProject = await pushLocalProjectToDb(activeProject);
        } catch {
          /* continue locally */
        }
      }

      const addedContacts: ProjectContact[] = [];
      let cloudSyncedCount = 0;

      for (const row of readyRows) {
        const contactId = genId('ct');
        const fallbackContact: ProjectContact = {
          id: contactId,
          name: row.name,
          phone: row.normalizedPhone,
          notes: row.notes,
          createdAt: new Date().toISOString(),
        };

        try {
          const res = await CloudflareApi.addProjectContact(targetProject.id, {
            id: contactId,
            name: row.name,
            phone: row.normalizedPhone,
            notes: row.notes,
            createdBy: currentUser?.id,
          });
          if (res?.success && res.contact) {
            addedContacts.push(res.contact);
            cloudSyncedCount++;
          } else {
            addedContacts.push(fallbackContact);
          }
        } catch (err: any) {
          if (isAuthErr(err)) setAuthSyncNeeded(true);
          if (err?.status === 409) continue;
          addedContacts.push(fallbackContact);
          markProjectUnsynced(targetProject.id);
        }
      }

      if (addedContacts.length > 0) {
        setProjects(prev =>
          prev.map(p =>
            p.id === targetProject.id
              ? {
                  ...p,
                  contacts: [...addedContacts.reverse(), ...p.contacts],
                  updatedAt: new Date().toISOString(),
                }
              : p
          )
        );
      }

      addToast({
        type: 'success',
        title: `Imported ${addedContacts.length} contact${addedContacts.length === 1 ? '' : 's'}`,
        description:
          cloudSyncedCount === addedContacts.length
            ? 'All imported contacts saved to database.'
            : `${cloudSyncedCount}/${addedContacts.length} synced to database.`,
      });
      setShowImportPreview(false);
      setImportRows([]);
      setImportFileName('');
    } finally {
      setIsImportingContacts(false);
    }
  };

  // ─── Exports ─────────────────────────────────────────────
  const handleExportCSV = () => {
    if (!activeProject) return;
    const rows = [
      ['Name', 'Phone', 'Notes'],
      ...activeProject.contacts.map(c => [c.name, c.phone, c.notes || '']),
    ];
    const csv = rows
      .map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeProject.name.replace(/\s+/g, '_')}_contacts.csv`;
    a.click();
    URL.revokeObjectURL(url);
    addToast({ type: 'success', title: 'CSV exported' });
  };

  const handleExportPDF = async () => {
    if (!activeProject) return;
    try {
      const res = await downloadProjectContactsPdf({
        project: activeProject,
        settings: dbState.settings,
      });
      if (res.success) addToast({ type: 'success', title: 'PDF exported' });
      else addToast({ type: 'error', title: 'PDF export failed', description: res.error });
    } catch (err: any) {
      addToast({ type: 'error', title: 'PDF error', description: err?.message || 'Failed.' });
    }
  };

  // ─── Saved Messages (Templates) CRUD ─────────────────────
  const handleSaveTemplate = (navigateBack = true): MessageTemplate | null => {
    const formattedBody = preserveMessageArrangement(msgBody);
    if (!formattedBody.trim()) {
      addToast({ type: 'error', title: 'Write a message body first' });
      return null;
    }
    if (formattedBody.length > 1000) {
      addToast({ type: 'error', title: 'Message too long', description: 'Maximum 1,000 characters.' });
      return null;
    }

    const firstLine = formattedBody.trim().split('\n')[0] || formattedBody.trim();
    const derivedTitle =
      msgTitle.trim() || (firstLine.length > 44 ? `${firstLine.slice(0, 44)}...` : firstLine);
    const now = new Date().toISOString();

    if (view.type === 'message_composer' && view.mode === 'edit_message' && view.templateId) {
      let updated: MessageTemplate | null = null;
      setTemplates(prev =>
        prev.map(t => {
          if (t.id !== view.templateId) return t;
          updated = {
            ...t,
            title: derivedTitle,
            sender: msgSender,
            body: formattedBody,
            updatedAt: now,
          };
          return updated;
        })
      );
      addToast({ type: 'success', title: 'Message updated' });
      if (navigateBack) {
        setView(view.returnTo);
      }
      return updated;
    }

    const created: MessageTemplate = {
      id: genId('msg'),
      title: derivedTitle,
      sender: msgSender,
      body: formattedBody,
      createdAt: now,
      updatedAt: now,
      createdBy: currentUser?.id,
    };
    setTemplates(prev => [created, ...prev]);
    addToast({ type: 'success', title: 'Message saved' });
    if (navigateBack && view.type === 'message_composer') {
      setView(view.returnTo);
    }
    return created;
  };

  const handleSaveSentRecordAsMessage = (record: SentMessageRecord) => {
    const now = new Date().toISOString();
    const title = `${record.projectName} (${formatDateTime(record.sentAt)})`;
    const created: MessageTemplate = {
      id: genId('msg'),
      title,
      sender: record.sender,
      body: preserveMessageArrangement(record.body),
      createdAt: now,
      updatedAt: now,
      createdBy: currentUser?.id,
    };
    setTemplates(prev => [created, ...prev]);
    addToast({
      type: 'success',
      title: 'Saved to Messages',
      description: 'You can edit or reuse it anytime from the Messages tab.',
    });
  };

  const executeDeleteTemplate = (template: MessageTemplate) => {
    setTemplates(prev => prev.filter(t => t.id !== template.id));
    addToast({ type: 'success', title: 'Message deleted' });
    setConfirmDialog(null);
  };

  const executeDeleteSentMessage = (record: SentMessageRecord) => {
    setSentMessages(prev => prev.filter(m => m.id !== record.id));
    if (composerResultRecordId === record.id) {
      setComposerResultRecordId(null);
    }
    addToast({ type: 'success', title: 'Sent message deleted from history' });
    setConfirmDialog(null);
  };

  // ─── Send & Resend SMS Dispatch (Exact Arrangement Preserved) ─
  const handleSendMessageNow = async (alsoSaveTemplate = false) => {
    if (isSendingNow) return;
    if (!composerTargetProject) {
      addToast({ type: 'error', title: 'Select a target project first' });
      return;
    }
    if (composerTargetProject.contacts.length === 0) {
      addToast({
        type: 'error',
        title: 'Project has no contacts',
        description: 'Add or import contacts before sending.',
      });
      return;
    }
    const formattedBody = preserveMessageArrangement(msgBody);
    if (!formattedBody.trim()) {
      addToast({ type: 'error', title: 'Message body is empty' });
      return;
    }
    if (formattedBody.length > 1000) {
      addToast({ type: 'error', title: 'Message exceeds 1,000 characters' });
      return;
    }

    if (alsoSaveTemplate) {
      handleSaveTemplate(false);
    }

    setIsSendingNow(true);
    setComposerResultRecordId(null);

    try {
      const res = await sendBulkSms({
        projectId: composerTargetProject.id,
        sender: msgSender,
        body: formattedBody,
      });

      if (res.success && res.stats) {
        const recipients: SentMessageRecipient[] = (res.results || []).map(r => ({
          contactId: r.contactId || '',
          name: r.name || 'Unnamed',
          phone: r.phone || '',
          success: Boolean(r.success ?? r.ok),
          error: r.error,
        }));

        const status: SentMessageStatus =
          res.stats.failed === 0
            ? 'SENT'
            : res.stats.sent === 0
            ? 'FAILED'
            : 'PARTIAL';

        const newRecord: SentMessageRecord = {
          id: genId('sent'),
          projectId: composerTargetProject.id,
          projectName: composerTargetProject.name,
          sender: msgSender,
          body: formattedBody,
          sentAt: new Date().toISOString(),
          sentBy: currentUser?.id,
          sentByName: currentUser?.name,
          status,
          stats: {
            total: res.stats.total,
            sent: res.stats.sent,
            failed: res.stats.failed,
          },
          recipients,
          retryCount: 0,
        };

        setSentMessages(prev => [newRecord, ...prev]);
        setComposerResultRecordId(newRecord.id);

        if (res.stats.failed === 0) {
          addToast({
            type: 'success',
            title: 'Message delivered to all recipients',
            description: `${res.stats.sent}/${res.stats.total} sent via ${msgSender}.`,
          });
        } else if (res.stats.sent === 0) {
          addToast({
            type: 'error',
            title: 'All deliveries failed',
            description: `${res.stats.failed} failed. Review failed numbers below and retry.`,
          });
        } else {
          addToast({
            type: 'info',
            title: 'Partial delivery completed',
            description: `${res.stats.sent} sent, ${res.stats.failed} failed.`,
          });
        }
      } else {
        addToast({
          type: 'error',
          title: 'Failed to send SMS',
          description: res.error || 'Verify Beem SMS configuration and try again.',
        });
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Network error',
        description: err?.message || 'Could not reach SMS server.',
      });
    } finally {
      setIsSendingNow(false);
    }
  };

  // Resend ONLY to failed numbers of an existing sent message
  const handleResendToFailed = async (record: SentMessageRecord) => {
    if (resendingMessageId) return;
    const failedRecipients = record.recipients.filter(r => !r.success);
    if (failedRecipients.length === 0) {
      addToast({ type: 'info', title: 'No failed recipients to resend' });
      return;
    }

    const onlyContactIds = failedRecipients
      .map(r => r.contactId)
      .filter((id): id is string => Boolean(id && id.trim()));
    const onlyPhones = failedRecipients
      .map(r => normalizePhone(r.phone))
      .filter(Boolean);

    setResendingMessageId(record.id);
    try {
      const res = await sendBulkSms({
        projectId: record.projectId,
        sender: record.sender,
        body: preserveMessageArrangement(record.body),
        onlyContactIds,
        onlyPhones,
      });

      if (res.success && Array.isArray(res.results)) {
        const resultById = new Map<string, SentMessageRecipient>();
        const resultByPhone = new Map<string, SentMessageRecipient>();
        for (const r of res.results) {
          const mapped: SentMessageRecipient = {
            contactId: r.contactId || '',
            name: r.name || 'Unnamed',
            phone: r.phone || '',
            success: Boolean(r.success ?? r.ok),
            error: r.error,
          };
          if (mapped.contactId) resultById.set(mapped.contactId, mapped);
          const norm = normalizePhone(mapped.phone);
          if (norm) resultByPhone.set(norm, mapped);
        }

        let newlyDelivered = 0;
        let stillFailed = 0;

        setSentMessages(prev =>
          prev.map(item => {
            if (item.id !== record.id) return item;
            const mergedRecipients = item.recipients.map(existing => {
              if (existing.success) return existing;
              const retryMatch =
                (existing.contactId && resultById.get(existing.contactId)) ||
                resultByPhone.get(normalizePhone(existing.phone));
              if (!retryMatch) {
                stillFailed++;
                return existing;
              }
              if (retryMatch.success) {
                newlyDelivered++;
                return { ...existing, success: true, error: undefined };
              }
              stillFailed++;
              return { ...existing, success: false, error: retryMatch.error || existing.error };
            });

            const total = mergedRecipients.length;
            const sent = mergedRecipients.filter(r => r.success).length;
            const failed = total - sent;
            const status: SentMessageStatus =
              failed === 0 ? 'SENT' : sent === 0 ? 'FAILED' : 'PARTIAL';

            return {
              ...item,
              recipients: mergedRecipients,
              stats: { total, sent, failed },
              status,
              retryCount: (item.retryCount || 0) + 1,
              lastRetriedAt: new Date().toISOString(),
            };
          })
        );

        if (stillFailed === 0) {
          addToast({
            type: 'success',
            title: 'All failed recipients delivered',
            description: `${newlyDelivered} previously failed number${newlyDelivered === 1 ? '' : 's'} now delivered.`,
          });
        } else if (newlyDelivered > 0) {
          addToast({
            type: 'info',
            title: 'Retry completed partially',
            description: `${newlyDelivered} delivered, ${stillFailed} still failed.`,
          });
        } else {
          addToast({
            type: 'error',
            title: 'Retry failed',
            description: `${stillFailed} recipient${stillFailed === 1 ? '' : 's'} still failed to deliver.`,
          });
        }
      } else {
        addToast({
          type: 'error',
          title: 'Failed to resend',
          description: res.error || 'Could not retry failed numbers.',
        });
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Retry network error',
        description: err?.message || 'Could not reach SMS server.',
      });
    } finally {
      setResendingMessageId(null);
    }
  };

  // Access guard
  if (!currentUser || (currentUser.role !== 'ADMIN' && !currentUser.permissions?.canManageProjects)) {
    return null;
  }

  // Flat sync banners (no boxed rounded cards — clean full-width flat strips)
  const renderSyncBanners = () => (
    <>
      {authSyncNeeded && (
        <div className="py-3 px-5 bg-amber-500/10 border-b border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-amber-300">Database sign-in required</div>
              <div className="text-[11px] text-amber-200/80 mt-0.5">
                Sign out and sign in again so projects, contacts, and SMS broadcasts sync with the database.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={logout}
            className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition"
          >
            Sign Out &amp; Sign In Again
          </button>
        </div>
      )}

      {!authSyncNeeded && syncError && (
        <div className="py-2.5 px-5 bg-rose-500/10 border-b border-rose-500/30 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{syncError}</span>
          </div>
          <button
            type="button"
            onClick={() => fetchProjectsFromCloud(true)}
            className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-semibold whitespace-nowrap shrink-0 transition"
          >
            Retry Sync
          </button>
        </div>
      )}
    </>
  );

  // Reusable flat "See More" button bar
  const renderSeeMoreButton = (
    shownCount: number,
    totalCount: number,
    step: number,
    onLoadMore: () => void,
    noun: string
  ) => {
    const remaining = totalCount - shownCount;
    if (remaining <= 0) return null;
    const nextBatch = Math.min(step, remaining);
    return (
      <div className="pt-4 pb-2 flex flex-col items-center gap-2 border-t border-slate-800/80">
        <button
          type="button"
          onClick={onLoadMore}
          className="w-full py-2.5 rounded-md bg-slate-900/70 hover:bg-slate-800 text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition"
        >
          <ChevronDown className="w-4 h-4" />
          <span>
            See More (+{nextBatch} of {remaining} remaining {noun})
          </span>
        </button>
        <span className="text-[11px] text-slate-500 tabular-nums">
          Showing {shownCount} of {totalCount} {noun}
        </span>
      </div>
    );
  };

  // Compact destructive delete confirmation dialog
  function renderConfirmDialog() {
    if (!confirmDialog) return null;

    let title = '';
    let description = '';
    let onConfirm = () => {};

    if (confirmDialog.kind === 'project') {
      title = `Delete "${confirmDialog.project.name}"?`;
      description = `This will remove the project and its ${confirmDialog.project.contacts.length} contact(s) from the database.`;
      onConfirm = () => executeDeleteProject(confirmDialog.project);
    } else if (confirmDialog.kind === 'contact') {
      title = `Delete contact "${confirmDialog.contact.name}"?`;
      description = `Phone ${formatPhoneDisplay(confirmDialog.contact.phone)} will be removed from this project.`;
      onConfirm = () => executeDeleteContact(confirmDialog.projectId, confirmDialog.contact);
    } else if (confirmDialog.kind === 'template') {
      title = `Delete message "${confirmDialog.template.title}"?`;
      description = 'This saved message will be permanently removed.';
      onConfirm = () => executeDeleteTemplate(confirmDialog.template);
    } else if (confirmDialog.kind === 'sent_message') {
      title = 'Delete sent message record?';
      description = `Remove this delivery log for ${confirmDialog.record.projectName} (${formatDateTime(confirmDialog.record.sentAt)}) from history.`;
      onConfirm = () => executeDeleteSentMessage(confirmDialog.record);
    }

    return (
      <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
        <div className="bg-slate-900 border border-slate-800 rounded-lg w-full max-w-sm p-5 space-y-4">
          <div className="space-y-1.5">
            <h3 className="text-sm font-bold text-white">{title}</h3>
            <p className="text-xs text-slate-400 leading-relaxed">{description}</p>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmDialog(null)}
              className="px-3.5 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="px-3.5 py-2 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition"
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // FLAT FULL-PAGE VIEW 1: CREATE / EDIT PROJECT (NO CONTAINERS)
  // =========================================================================
  if (view.type === 'project_form') {
    const isEditing = Boolean(view.editingProjectId);
    const previewColor = COLOR_MAP[formProjectColor];

    return (
      <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100">
        <header className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setView(view.returnTo)}
              className="p-2 rounded-md hover:bg-slate-800 text-slate-200 transition shrink-0"
              title="Back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="text-xs text-slate-400 flex items-center gap-1.5">
                <span>Projects</span>
                <span className="text-slate-600">/</span>
                <span className="text-slate-300">{isEditing ? 'Edit Project' : 'New Project'}</span>
              </div>
              <h1 className="text-base font-bold text-white truncate">
                {isEditing ? `Edit ${activeProject?.name || 'Project'}` : 'Create New Project'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setView(view.returnTo)}
              className="px-3.5 py-2 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-semibold whitespace-nowrap transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="flat-project-form"
              disabled={savingProject}
              className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-50"
            >
              {savingProject ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              {isEditing ? 'Save Changes' : 'Create Project'}
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto px-5 md:px-8 py-6">
          <form
            id="flat-project-form"
            onSubmit={handleSaveProject}
            className="max-w-3xl mx-auto space-y-6"
          >
            <div className="pb-4 border-b border-slate-800/80">
              <h2 className="text-sm font-semibold text-white">Project Details</h2>
              <p className="text-xs text-slate-400 mt-1">
                Organize customer phone numbers by campaign, shop branch, or audience group.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-2">
                Project Name <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                required
                value={formProjectName}
                onChange={e => setFormProjectName(e.target.value)}
                placeholder="e.g. Wholesale Hardware Clients, Goba Regulars"
                className="w-full px-3.5 py-2.5 rounded-md bg-slate-900/60 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-2">
                Description
              </label>
              <textarea
                rows={4}
                value={formProjectDesc}
                onChange={e => setFormProjectDesc(e.target.value)}
                placeholder="Briefly describe who belongs in this contact list..."
                className="w-full px-3.5 py-2.5 rounded-md bg-slate-900/60 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 resize-y transition"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-2.5">
                Accent Color
              </label>
              <div className="flex flex-wrap items-center gap-2.5">
                {PROJECT_COLORS.map(colorKey => {
                  const c = COLOR_MAP[colorKey];
                  const selected = formProjectColor === colorKey;
                  return (
                    <button
                      key={colorKey}
                      type="button"
                      onClick={() => setFormProjectColor(colorKey)}
                      className={`px-3.5 py-2 rounded-md border text-xs font-medium inline-flex items-center gap-2 transition ${
                        selected
                          ? `${c.border} ${c.bg} text-white`
                          : 'border-slate-800 bg-transparent text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <span className={`w-2.5 h-2.5 rounded-full ${c.dot}`} />
                      <span>{c.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Flat inline preview */}
            <div className="pt-5 border-t border-slate-800/80 space-y-2">
              <div className="text-[11px] uppercase tracking-wider font-semibold text-slate-500">
                Preview
              </div>
              <div className="flex items-start gap-2.5">
                <span className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${previewColor.dot}`} />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white">
                    {formProjectName.trim() || 'Untitled Project'}
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {formProjectDesc.trim() || 'No description added yet.'}
                  </p>
                </div>
              </div>
            </div>

            <div className="pt-5 border-t border-slate-800/80 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setView(view.returnTo)}
                className="px-4 py-2 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingProject}
                className="px-5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50"
              >
                {savingProject ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                {isEditing ? 'Save Project Changes' : 'Create Project'}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // =========================================================================
  // FLAT FULL-PAGE VIEW 2: CREATE / EDIT / SEND / RESEND MESSAGE
  // =========================================================================
  if (view.type === 'message_composer') {
    const isEditingTemplate = view.mode === 'edit_message';
    const isCreatingTemplate = view.mode === 'create_message';
    const isEditAndResend = view.mode === 'edit_and_resend';

    const pageTitle = isEditingTemplate
      ? 'Edit Message'
      : isCreatingTemplate
      ? 'Create Message'
      : isEditAndResend
      ? 'Edit & Resend Message'
      : composerTargetProject
      ? `Send Message to ${composerTargetProject.name}`
      : 'Compose Message';

    const normalizedPreviewBody = preserveMessageArrangement(msgBody);
    const charCount = normalizedPreviewBody.length;
    const smsParts = charCount === 0 ? 0 : Math.ceil(charCount / 160);
    const sampleName =
      composerTargetProject?.contacts[0]?.name.trim().split(' ')[0] || 'Juma';
    const livePreview = normalizedPreviewBody.trim()
      ? normalizedPreviewBody.replace(/\{name\}/gi, sampleName)
      : '';

    const targetValidCount = composerTargetProject
      ? composerTargetProject.contacts.filter(c => validatePhone(c.phone)).length
      : 0;
    const targetInvalidCount = composerTargetProject
      ? composerTargetProject.contacts.length - targetValidCount
      : 0;

    return (
      <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100">
        <header className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setView(view.returnTo)}
              className="p-2 rounded-md hover:bg-slate-800 text-slate-200 transition shrink-0"
              title="Back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="text-xs text-slate-400 flex items-center gap-1.5">
                <span>Messages</span>
                <span className="text-slate-600">/</span>
                <span className="text-slate-300 truncate">{pageTitle}</span>
              </div>
              <h1 className="text-base font-bold text-white truncate">{pageTitle}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setView(view.returnTo)}
              className="px-3.5 py-2 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-semibold whitespace-nowrap transition"
            >
              Back
            </button>
            <button
              type="button"
              onClick={() => handleSaveTemplate(true)}
              className="px-3.5 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
            >
              <Save className="w-3.5 h-3.5" />
              {isEditingTemplate ? 'Save Changes' : 'Save Message'}
            </button>
            <button
              type="button"
              onClick={() => handleSendMessageNow(isEditingTemplate || isCreatingTemplate)}
              disabled={isSendingNow || !composerTargetProject || composerTargetProject.contacts.length === 0}
              className="px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-50"
            >
              {isSendingNow ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              {isSendingNow
                ? 'Sending...'
                : isEditAndResend
                ? 'Resend Edited Message'
                : 'Send Now'}
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto px-5 md:px-8 py-6">
          <div className="max-w-4xl mx-auto space-y-6">
            {/* Quick Load Saved Message */}
            {!isEditingTemplate && templates.length > 0 && (
              <div className="pb-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-slate-200">Load Saved Message</div>
                  <div className="text-[11px] text-slate-400">
                    Prefill sender and message layout from your saved messages.
                  </div>
                </div>
                <select
                  value=""
                  onChange={e => {
                    const found = templates.find(t => t.id === e.target.value);
                    if (found) {
                      setMsgTitle(found.title);
                      setMsgSender(found.sender);
                      setMsgBody(found.body);
                    }
                  }}
                  className="px-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-blue-500 min-w-[220px]"
                >
                  <option value="">Choose saved message...</option>
                  {templates.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.title} ({t.sender})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Title + Target Project */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Message Title{' '}
                  <span className="text-slate-500 font-normal">(for Saved Messages)</span>
                </label>
                <input
                  type="text"
                  value={msgTitle}
                  onChange={e => setMsgTitle(e.target.value)}
                  placeholder="e.g. Monthly Stock Update, Weekend Promo"
                  className="w-full px-3.5 py-2.5 rounded-md bg-slate-900/60 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Target Project
                </label>
                <select
                  value={msgProjectId}
                  onChange={e => {
                    setMsgProjectId(e.target.value);
                    setComposerResultRecordId(null);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-md bg-slate-900/60 border border-slate-800 text-sm text-white focus:outline-none focus:border-blue-500 transition"
                >
                  <option value="">Select project to send to...</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.contacts.length} contacts)
                    </option>
                  ))}
                </select>
                {composerTargetProject && (
                  <div className="mt-1.5 text-[11px] text-slate-400 tabular-nums flex items-center gap-2">
                    <span className="text-emerald-400">{targetValidCount} valid</span>
                    {targetInvalidCount > 0 && (
                      <>
                        <span className="text-slate-600">·</span>
                        <span className="text-rose-400">{targetInvalidCount} invalid</span>
                      </>
                    )}
                    <span className="text-slate-600">·</span>
                    <span>{composerTargetProject.contacts.length} total contacts</span>
                  </div>
                )}
              </div>
            </div>

            {/* Sender ID */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-2">
                Beem Sender ID
              </label>
              <div className="flex flex-wrap items-center gap-2.5">
                {BEEM_SENDERS.map(senderOption => {
                  const active = msgSender === senderOption;
                  return (
                    <button
                      key={senderOption}
                      type="button"
                      onClick={() => setMsgSender(senderOption)}
                      className={`px-4 py-2 rounded-md border text-xs font-semibold inline-flex items-center gap-2 transition ${
                        active
                          ? 'border-blue-500 bg-blue-500/15 text-white'
                          : 'border-slate-800 bg-transparent text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      {active && <Check className="w-3.5 h-3.5 text-blue-400" />}
                      <span>{senderOption}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Large Message Body Typing Area (Exact Arrangement Preserved) */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <label className="text-xs font-semibold text-slate-300">
                  Message Body <span className="text-rose-400">*</span>
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setMsgBody(prev => `${prev}${prev && !prev.endsWith(' ') && !prev.endsWith('\n') ? ' ' : ''}{name}`)
                  }
                  className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1 transition"
                >
                  <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                  Insert {'{name}'}
                </button>
              </div>
              <textarea
                rows={12}
                value={msgBody}
                onChange={e => setMsgBody(e.target.value)}
                maxLength={1000}
                placeholder={`Habari {name},\n\nAndika ujumbe wako hapa ukiwa umepangwa mstari kwa mstari jinsi unavyotaka upokelewe.\n\nAsante,\n${msgSender}`}
                className="w-full min-h-[280px] px-4 py-3.5 rounded-md bg-slate-900/60 border border-slate-800 text-[15px] text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 resize-y leading-relaxed whitespace-pre-wrap transition"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 tabular-nums">
                <span>
                  Line breaks, blank lines, and spacing are preserved exactly as arranged. Use{' '}
                  <code className="text-slate-200 font-mono">{'{name}'}</code> for first name.
                </span>
                <span className={charCount > 900 ? 'text-amber-400 font-medium' : ''}>
                  {charCount}/1000 chars · {smsParts} SMS {smsParts === 1 ? 'part' : 'parts'}
                </span>
              </div>
            </div>

            {/* Flat Action Bar */}
            <div className="pt-4 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                Direct immediate send via Beem SMS.
              </span>

              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleSaveTemplate(true)}
                  className="px-4 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
                >
                  <Save className="w-3.5 h-3.5" />
                  {isEditingTemplate ? 'Save Message Changes' : 'Save Message Only'}
                </button>
                <button
                  type="button"
                  onClick={() => handleSendMessageNow(isEditingTemplate || isCreatingTemplate)}
                  disabled={
                    isSendingNow ||
                    !composerTargetProject ||
                    composerTargetProject.contacts.length === 0
                  }
                  className="px-5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-50"
                >
                  {isSendingNow ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  {isSendingNow
                    ? 'Dispatching SMS...'
                    : isEditAndResend
                    ? `Resend to ${composerTargetProject?.contacts.length || 0} Contacts`
                    : isEditingTemplate
                    ? `Save & Send to ${composerTargetProject?.contacts.length || 0} Contacts`
                    : `Send Now (${composerTargetProject?.contacts.length || 0})`}
                </button>
              </div>
            </div>

            {/* Flat Live SMS Preview (Exact Arrangement) */}
            {livePreview && (
              <div className="pt-5 border-t border-slate-800/80 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="uppercase tracking-wider font-semibold text-slate-500">
                    Exact SMS Preview ({sampleName})
                  </span>
                  <span className="font-semibold text-slate-300">From: {msgSender}</span>
                </div>
                <div className="text-[15px] text-slate-200 whitespace-pre-wrap break-words leading-relaxed pl-3 border-l-2 border-slate-700">
                  {livePreview}
                </div>
              </div>
            )}

            {/* Flat Inline Delivery Report */}
            {composerResultRecord && (
              <div className="pt-5 border-t border-slate-800 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-white">Delivery Report</h2>
                  <button
                    type="button"
                    onClick={() => openProjectWorkspace(composerResultRecord.projectId, 'sent')}
                    className="text-xs font-semibold text-blue-400 hover:text-blue-300 transition"
                  >
                    Open Project Sent History &rarr;
                  </button>
                </div>

                <SentMessageItem
                  record={composerResultRecord}
                  showProjectName
                  isResendingFailed={resendingMessageId === composerResultRecord.id}
                  onResendFailed={handleResendToFailed}
                  onEditAndResend={rec => openEditAndResendSentMessage(rec, view.returnTo)}
                  onSaveAsMessage={handleSaveSentRecordAsMessage}
                  onDelete={rec => setConfirmDialog({ kind: 'sent_message', record: rec })}
                  formatPhoneDisplay={formatPhoneDisplay}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // FLAT FULL-PAGE VIEW 3: PROJECT DETAIL (CONTACTS + SENT MESSAGES)
  // =========================================================================
  if (view.type === 'project_detail' && activeProject) {
    const colorStyle = COLOR_MAP[activeProject.color] || COLOR_MAP.emerald;
    const projectSentCount = sentMessages.filter(m => m.projectId === activeProject.id).length;
    const projectFailedCount = sentMessages
      .filter(m => m.projectId === activeProject.id)
      .reduce((sum, m) => sum + m.stats.failed, 0);
    const readyImportCount = importRows.filter(r => r.status === 'READY').length;
    const duplicateImportCount = importRows.filter(r => r.status === 'DUPLICATE').length;
    const invalidImportCount = importRows.filter(r => r.status === 'INVALID').length;

    return (
      <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100">
        {/* Flat Top Bar */}
        <header className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setView({ type: 'home', tab: 'projects', messagesSubTab: 'saved' })}
              className="p-2 rounded-md hover:bg-slate-800 text-slate-200 transition shrink-0"
              title="Back to Projects"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="text-xs text-slate-400 flex items-center gap-1.5">
                <span>Projects</span>
                <span className="text-slate-600">/</span>
                <span className="text-slate-300 truncate">{activeProject.name}</span>
              </div>
              <div className="flex items-center gap-2 mt-0.5">
                <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${colorStyle.dot}`} />
                <h1 className="text-base font-bold text-white truncate">{activeProject.name}</h1>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={() => openEditProjectPage(activeProject, view)}
              className="px-3 py-1.5 rounded-md hover:bg-slate-800 text-slate-300 hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
            >
              <Edit2 className="w-3.5 h-3.5" />
              Edit Project
            </button>
            <button
              type="button"
              onClick={() => setConfirmDialog({ kind: 'project', project: activeProject })}
              className="px-3 py-1.5 rounded-md hover:bg-rose-600/20 text-slate-400 hover:text-rose-400 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
            <button
              type="button"
              onClick={() => openSendToProjectPage(activeProject, undefined, view)}
              className="px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
            >
              <Send className="w-3.5 h-3.5" />
              Send Message
            </button>
          </div>
        </header>

        {/* Flat Subheader + Underline Tabs */}
        <div className="px-5 border-b border-slate-800 shrink-0">
          {activeProject.description && (
            <p className="pt-3 text-xs text-slate-400 max-w-3xl">{activeProject.description}</p>
          )}
          <div className="pt-2.5 flex flex-wrap items-center justify-between gap-4">
            <nav className="flex items-center gap-6">
              <button
                type="button"
                onClick={() => setView({ ...view, subTab: 'contacts' })}
                className={`pb-3 text-xs font-semibold border-b-2 inline-flex items-center gap-2 whitespace-nowrap transition ${
                  view.subTab === 'contacts'
                    ? 'border-blue-500 text-white'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Contacts</span>
                <span className="tabular-nums text-slate-400">({activeProject.contacts.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setView({ ...view, subTab: 'sent' })}
                className={`pb-3 text-xs font-semibold border-b-2 inline-flex items-center gap-2 whitespace-nowrap transition ${
                  view.subTab === 'sent'
                    ? 'border-blue-500 text-white'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span>Sent Messages</span>
                <span className="tabular-nums text-slate-400">({projectSentCount})</span>
                {projectFailedCount > 0 && (
                  <span className="text-rose-400 tabular-nums font-semibold">
                    · {projectFailedCount} failed
                  </span>
                )}
              </button>
            </nav>

            <div className="pb-3 text-xs text-slate-500 tabular-nums hidden sm:block">
              Updated {formatDateTime(activeProject.updatedAt)}
            </div>
          </div>
        </div>

        {renderSyncBanners()}

        {/* Flat Full-Page Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {/* SUB-TAB A: CONTACTS (10 then See More) */}
          {view.subTab === 'contacts' && (
            <div className="max-w-5xl mx-auto space-y-4">
              <input
                ref={excelInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleExcelFileSelected}
                className="hidden"
              />

              {/* Flat Toolbar */}
              <div className="pb-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[220px] max-w-md">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={contactSearch}
                    onChange={e => setContactSearch(e.target.value)}
                    placeholder="Search contacts by name, phone, or notes..."
                    className="w-full pl-9 pr-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={openAddContactForm}
                    className="px-3 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Contact
                  </button>
                  <button
                    type="button"
                    onClick={() => excelInputRef.current?.click()}
                    className="px-3 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                    Import Excel
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadExcelTemplate}
                    className="px-3 py-2 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Template
                  </button>
                  {activeProject.contacts.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={handleExportCSV}
                        className="px-2.5 py-2 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap transition"
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        CSV
                      </button>
                      <button
                        type="button"
                        onClick={handleExportPDF}
                        className="px-2.5 py-2 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap transition"
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        PDF
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Flat Inline Add/Edit Contact Form */}
              {contactFormOpen && (
                <form
                  onSubmit={handleSaveContact}
                  className="py-4 border-b border-slate-800 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-white">
                      {editingContactId ? 'Edit Contact' : 'New Contact'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setContactFormOpen(false);
                        setEditingContactId(null);
                      }}
                      className="text-slate-400 hover:text-white transition"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <input
                      type="text"
                      required
                      value={formContactName}
                      onChange={e => setFormContactName(e.target.value)}
                      placeholder="Full Name *"
                      className="px-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <input
                      type="tel"
                      required
                      value={formContactPhone}
                      onChange={e => setFormContactPhone(e.target.value)}
                      placeholder="Phone (e.g. 0712345678) *"
                      className="px-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <input
                      type="text"
                      value={formContactNotes}
                      onChange={e => setFormContactNotes(e.target.value)}
                      placeholder="Notes (optional)"
                      className="px-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setContactFormOpen(false);
                        setEditingContactId(null);
                      }}
                      className="px-3 py-1.5 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-medium"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingContact}
                      className="px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {savingContact ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      {editingContactId ? 'Update Contact' : 'Save Contact'}
                    </button>
                  </div>
                </form>
              )}

              {/* Flat Inline Excel Import Preview */}
              {showImportPreview && (
                <div className="py-4 border-b border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Excel Import Preview — {importFileName}
                      </div>
                      <div className="text-[11px] text-slate-400 tabular-nums mt-0.5 flex items-center gap-2">
                        <span className="text-emerald-400 font-medium">{readyImportCount} ready</span>
                        <span className="text-slate-600">·</span>
                        <span className="text-amber-400">{duplicateImportCount} duplicate</span>
                        <span className="text-slate-600">·</span>
                        <span className="text-rose-400">{invalidImportCount} invalid</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowImportPreview(false);
                          setImportRows([]);
                        }}
                        className="px-3 py-1.5 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-medium"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmExcelImport}
                        disabled={isImportingContacts || readyImportCount === 0}
                        className="px-4 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {isImportingContacts ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        Import {readyImportCount} Contact{readyImportCount === 1 ? '' : 's'}
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto max-h-72 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400">
                          <th className="py-2 pr-4 font-medium">Row</th>
                          <th className="py-2 pr-4 font-medium">Name</th>
                          <th className="py-2 pr-4 font-medium">Phone</th>
                          <th className="py-2 pr-4 font-medium">Notes</th>
                          <th className="py-2 font-medium text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {importRows.slice(0, 200).map(r => (
                          <tr key={r.rowNum}>
                            <td className="py-2 pr-4 text-slate-500 tabular-nums">{r.rowNum}</td>
                            <td className="py-2 pr-4 text-slate-200">{r.name}</td>
                            <td className="py-2 pr-4 font-mono tabular-nums text-slate-300">
                              {r.normalizedPhone ? formatPhoneDisplay(r.normalizedPhone) : r.phone}
                            </td>
                            <td className="py-2 pr-4 text-slate-400">{r.notes || '—'}</td>
                            <td className="py-2 text-right whitespace-nowrap">
                              {r.status === 'READY' ? (
                                <span className="text-emerald-400 font-medium">Ready</span>
                              ) : r.status === 'DUPLICATE' ? (
                                <span className="text-amber-400">{r.reason}</span>
                              ) : (
                                <span className="text-rose-400">{r.reason}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Flat Contacts Table (10 then See More) */}
              {activeProject.contacts.length === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <Users className="w-8 h-8 text-slate-600 mx-auto" />
                  <div className="text-sm font-semibold text-white">No contacts in this project yet</div>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Add your first customer manually or import a spreadsheet with Name and Phone columns.
                  </p>
                  <div className="pt-2 flex items-center justify-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={openAddContactForm}
                      className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add First Contact
                    </button>
                    <button
                      type="button"
                      onClick={() => excelInputRef.current?.click()}
                      className="px-4 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                      Import from Excel
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400">
                          <th className="py-2.5 pr-4 font-medium">#</th>
                          <th className="py-2.5 pr-4 font-medium">Name</th>
                          <th className="py-2.5 pr-4 font-medium">Phone Number</th>
                          <th className="py-2.5 pr-4 font-medium">Notes</th>
                          <th className="py-2.5 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {visibleProjectContacts.map((contact, idx) => (
                          <tr key={contact.id} className="hover:bg-slate-900/50 transition">
                            <td className="py-3 pr-4 text-slate-500 tabular-nums">{idx + 1}</td>
                            <td className="py-3 pr-4 font-medium text-slate-100 whitespace-nowrap">
                              {contact.name}
                            </td>
                            <td className="py-3 pr-4 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                              {formatPhoneDisplay(contact.phone)}
                            </td>
                            <td className="py-3 pr-4 text-slate-400 max-w-xs truncate">
                              {contact.notes || '—'}
                            </td>
                            <td className="py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => openEditContactForm(contact)}
                                  className="text-slate-300 hover:text-white font-medium transition"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmDialog({
                                      kind: 'contact',
                                      projectId: activeProject.id,
                                      contact,
                                    })
                                  }
                                  className="text-slate-400 hover:text-rose-400 font-medium transition"
                                >
                                  Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {renderSeeMoreButton(
                    visibleProjectContacts.length,
                    filteredProjectContacts.length,
                    CONTACTS_STEP,
                    () => setVisibleContactsCount(c => c + CONTACTS_STEP),
                    'contacts'
                  )}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB B: SENT MESSAGES PER PROJECT (6 then See More +5) */}
          {view.subTab === 'sent' && (
            <div className="max-w-4xl mx-auto space-y-2">
              <div className="pb-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4">
                  {(
                    [
                      { id: 'ALL', label: 'All Messages' },
                      { id: 'FAILED_ONLY', label: 'Has Failed' },
                      { id: 'DELIVERED', label: 'Fully Delivered' },
                    ] as const
                  ).map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setProjectSentFilter(opt.id)}
                      className={`text-xs font-semibold whitespace-nowrap transition ${
                        projectSentFilter === opt.id
                          ? 'text-white'
                          : 'text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => openSendToProjectPage(activeProject, undefined, view)}
                  className="px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
                >
                  <Send className="w-3.5 h-3.5" />
                  Send New Message
                </button>
              </div>

              {activeProjectSentMessages.length === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <MessageSquare className="w-8 h-8 text-slate-600 mx-auto" />
                  <div className="text-sm font-semibold text-white">
                    {projectSentCount === 0
                      ? 'No messages sent to this project yet'
                      : 'No messages match this filter'}
                  </div>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Every SMS broadcast sent to {activeProject.name} appears here with full delivery status, failed numbers, and one-click retry.
                  </p>
                  {projectSentCount === 0 && (
                    <button
                      type="button"
                      onClick={() => openSendToProjectPage(activeProject, undefined, view)}
                      className="px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send First Message
                    </button>
                  )}
                </div>
              ) : (
                <div>
                  <div className="divide-y divide-slate-800/80">
                    {visibleProjectSentMessages.map(record => (
                      <SentMessageItem
                        key={record.id}
                        record={record}
                        isResendingFailed={resendingMessageId === record.id}
                        onResendFailed={handleResendToFailed}
                        onEditAndResend={rec => openEditAndResendSentMessage(rec, view)}
                        onSaveAsMessage={handleSaveSentRecordAsMessage}
                        onDelete={rec => setConfirmDialog({ kind: 'sent_message', record: rec })}
                        formatPhoneDisplay={formatPhoneDisplay}
                      />
                    ))}
                  </div>

                  {renderSeeMoreButton(
                    visibleProjectSentMessages.length,
                    activeProjectSentMessages.length,
                    MESSAGES_STEP,
                    () => setVisibleProjectSentCount(c => c + MESSAGES_STEP),
                    'messages'
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {renderConfirmDialog()}
      </div>
    );
  }

  // =========================================================================
  // FLAT FULL-PAGE VIEW 4: HOME (FACEBOOK-STYLE FLAT PROJECTS & MESSAGES FEED)
  // =========================================================================
  const homeTab = view.type === 'home' ? view.tab : 'projects';
  const messagesSubTab = view.type === 'home' ? view.messagesSubTab : 'saved';

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100">
      {/* Flat Top Bar */}
      <header className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <FolderKanban className="w-5 h-5 text-blue-400 shrink-0" />
          <div className="min-w-0">
            <h1 className="text-base font-bold text-white truncate">Projects &amp; Messaging</h1>
            <p className="text-xs text-slate-400 truncate">
              Manage contact lists, compose reusable messages, and track failed SMS retries
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {unsyncedProjectIds.length > 0 && (
            <button
              type="button"
              onClick={handleSyncAllUnsynced}
              disabled={syncingUnsynced}
              className="px-3 py-2 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-50"
            >
              {syncingUnsynced ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              Sync {unsyncedProjectIds.length} to DB
            </button>
          )}
          <button
            type="button"
            onClick={() => fetchProjectsFromCloud(true)}
            disabled={loadingData}
            className="px-3 py-2 rounded-md hover:bg-slate-800 text-slate-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-50"
            title="Refresh projects from database"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() =>
              openCreateMessagePage({ type: 'home', tab: 'messages', messagesSubTab: 'saved' })
            }
            className="px-3.5 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
          >
            <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
            New Message
          </button>
          <button
            type="button"
            onClick={() =>
              openCreateProjectPage({ type: 'home', tab: 'projects', messagesSubTab })
            }
            className="px-3.5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
          >
            <Plus className="w-4 h-4" />
            New Project
          </button>
        </div>
      </header>

      {/* Flat Summary Strip + Main Tabs */}
      <div className="px-5 border-b border-slate-800 shrink-0">
        <div className="py-2.5 border-b border-slate-800/70 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs tabular-nums">
          <div>
            <span className="text-slate-500">Projects:</span>{' '}
            <span className="font-semibold text-white">{summaryStats.totalProjects}</span>
          </div>
          <div>
            <span className="text-slate-500">Contacts:</span>{' '}
            <span className="font-semibold text-white">{summaryStats.totalContacts}</span>
          </div>
          <div>
            <span className="text-slate-500">Saved Messages:</span>{' '}
            <span className="font-semibold text-white">{summaryStats.totalSavedMessages}</span>
          </div>
          <div>
            <span className="text-slate-500">Sent Broadcasts:</span>{' '}
            <span className="font-semibold text-white">{summaryStats.totalSentMessages}</span>
          </div>
          <div>
            <span className="text-slate-500">Failed Numbers:</span>{' '}
            <span
              className={`font-semibold ${
                summaryStats.totalFailed > 0 ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {summaryStats.totalFailed}
            </span>
          </div>
        </div>

        <nav className="flex items-center gap-6 pt-2.5">
          <button
            type="button"
            onClick={() => setView({ type: 'home', tab: 'projects', messagesSubTab })}
            className={`pb-3 text-xs font-semibold border-b-2 inline-flex items-center gap-2 whitespace-nowrap transition ${
              homeTab === 'projects'
                ? 'border-blue-500 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <FolderKanban className="w-3.5 h-3.5" />
            <span>Projects</span>
            <span className="tabular-nums text-slate-400">({projects.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setView({ type: 'home', tab: 'messages', messagesSubTab })}
            className={`pb-3 text-xs font-semibold border-b-2 inline-flex items-center gap-2 whitespace-nowrap transition ${
              homeTab === 'messages'
                ? 'border-blue-500 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Messages</span>
            <span className="tabular-nums text-slate-400">
              ({templates.length + sentMessages.length})
            </span>
            {summaryStats.totalFailed > 0 && (
              <span className="text-rose-400 tabular-nums font-semibold">
                · {summaryStats.totalFailed} failed
              </span>
            )}
          </button>
        </nav>
      </div>

      {renderSyncBanners()}

      {/* Flat Main Feed */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        {/* TAB 1: FLAT PROJECTS FEED (6 then See More) */}
        {homeTab === 'projects' && (
          <div className="max-w-4xl mx-auto">
            <div className="pb-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[220px] max-w-md">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={projectSearch}
                  onChange={e => setProjectSearch(e.target.value)}
                  placeholder="Search projects or contact numbers..."
                  className="w-full pl-9 pr-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="text-xs text-slate-500 tabular-nums">
                Showing {visibleProjects.length} of {filteredProjects.length} project
                {filteredProjects.length === 1 ? '' : 's'}
              </div>
            </div>

            {filteredProjects.length === 0 ? (
              <div className="py-12 text-center space-y-3">
                <FolderKanban className="w-9 h-9 text-slate-600 mx-auto" />
                <div className="text-sm font-semibold text-white">
                  {projects.length === 0 ? 'No projects yet' : 'No matching projects'}
                </div>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  {projects.length === 0
                    ? 'Create your first project to organize customer contacts and send SMS updates.'
                    : 'Try another search term or clear your search filter.'}
                </p>
                {projects.length === 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      openCreateProjectPage({ type: 'home', tab: 'projects', messagesSubTab })
                    }
                    className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    Create First Project
                  </button>
                )}
              </div>
            ) : (
              <div>
                <div className="divide-y divide-slate-800/80">
                  {visibleProjects.map(project => {
                    const color = COLOR_MAP[project.color] || COLOR_MAP.emerald;
                    const pStats = sentStatsByProject.get(project.id) || {
                      messageCount: 0,
                      totalFailed: 0,
                    };
                    const isUnsynced = unsyncedProjectIds.includes(project.id);

                    return (
                      <article
                        key={project.id}
                        className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-900/30 transition px-1"
                      >
                        <div
                          onClick={() => openProjectWorkspace(project.id, 'contacts')}
                          className="cursor-pointer min-w-0 flex-1 space-y-1"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${color.dot}`} />
                            <h3 className="text-sm font-semibold text-white truncate">
                              {project.name}
                            </h3>
                            {isUnsynced && (
                              <span className="text-[11px] font-medium text-amber-400 whitespace-nowrap">
                                · Local only
                              </span>
                            )}
                          </div>

                          {project.description && (
                            <p className="text-xs text-slate-400 line-clamp-2 pl-4.5">
                              {project.description}
                            </p>
                          )}

                          <div className="pl-4.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs tabular-nums text-slate-400">
                            <span className="text-slate-200 font-medium">
                              {project.contacts.length} contact
                              {project.contacts.length === 1 ? '' : 's'}
                            </span>
                            <span className="text-slate-600">·</span>
                            <span>{pStats.messageCount} sent</span>
                            {pStats.totalFailed > 0 && (
                              <>
                                <span className="text-slate-600">·</span>
                                <span className="text-rose-400 font-semibold">
                                  {pStats.totalFailed} failed
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-3 flex-wrap pl-4.5 sm:pl-0 shrink-0 text-xs">
                          <button
                            type="button"
                            onClick={() => openProjectWorkspace(project.id, 'contacts')}
                            className="text-slate-200 hover:text-white font-semibold whitespace-nowrap transition"
                          >
                            Open
                          </button>
                          {pStats.messageCount > 0 && (
                            <button
                              type="button"
                              onClick={() => openProjectWorkspace(project.id, 'sent')}
                              className={`font-medium whitespace-nowrap transition ${
                                pStats.totalFailed > 0
                                  ? 'text-rose-400 hover:text-rose-300'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              {pStats.totalFailed > 0
                                ? `Failed (${pStats.totalFailed})`
                                : `Sent (${pStats.messageCount})`}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              openSendToProjectPage(project, undefined, {
                                type: 'home',
                                tab: 'projects',
                                messagesSubTab,
                              })
                            }
                            className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1 whitespace-nowrap transition"
                          >
                            <Send className="w-3 h-3" />
                            Send
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openEditProjectPage(project, {
                                type: 'home',
                                tab: 'projects',
                                messagesSubTab,
                              })
                            }
                            className="text-slate-400 hover:text-white font-medium whitespace-nowrap transition"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDialog({ kind: 'project', project })}
                            className="text-slate-400 hover:text-rose-400 font-medium whitespace-nowrap transition"
                          >
                            Delete
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>

                {renderSeeMoreButton(
                  visibleProjects.length,
                  filteredProjects.length,
                  PROJECTS_STEP,
                  () => setVisibleProjectsCount(c => c + PROJECTS_STEP),
                  'projects'
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: FLAT MESSAGES FEED (SAVED + SENT — 6 then See More +5) */}
        {homeTab === 'messages' && (
          <div className="max-w-4xl mx-auto">
            {/* Flat Sub-tab Bar */}
            <div className="pb-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-5">
                <button
                  type="button"
                  onClick={() =>
                    setView({ type: 'home', tab: 'messages', messagesSubTab: 'saved' })
                  }
                  className={`text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition ${
                    messagesSubTab === 'saved'
                      ? 'text-white'
                      : 'text-slate-500 hover:text-slate-200'
                  }`}
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  <span>Saved Messages</span>
                  <span className="tabular-nums text-slate-400">({templates.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setView({ type: 'home', tab: 'messages', messagesSubTab: 'sent' })
                  }
                  className={`text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition ${
                    messagesSubTab === 'sent'
                      ? 'text-white'
                      : 'text-slate-500 hover:text-slate-200'
                  }`}
                >
                  <History className="w-3.5 h-3.5" />
                  <span>Sent Messages</span>
                  <span className="tabular-nums text-slate-400">({sentMessages.length})</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  openCreateMessagePage({
                    type: 'home',
                    tab: 'messages',
                    messagesSubTab,
                  })
                }
                className="px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
              >
                <Plus className="w-3.5 h-3.5" />
                Create Message
              </button>
            </div>

            {/* SUB-TAB 2A: SAVED MESSAGES (6 then See More +5) */}
            {messagesSubTab === 'saved' && (
              <div>
                <div className="py-3 border-b border-slate-800/60">
                  <div className="relative max-w-md">
                    <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={templateSearch}
                      onChange={e => setTemplateSearch(e.target.value)}
                      placeholder="Search saved messages..."
                      className="w-full pl-9 pr-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                {filteredTemplates.length === 0 ? (
                  <div className="py-12 text-center space-y-3">
                    <Bookmark className="w-8 h-8 text-slate-600 mx-auto" />
                    <div className="text-sm font-semibold text-white">
                      {templates.length === 0
                        ? 'No saved messages yet'
                        : 'No matching saved messages'}
                    </div>
                    <p className="text-xs text-slate-400 max-w-md mx-auto">
                      Create reusable SMS messages that you can edit anytime and send immediately to any project.
                    </p>
                    {templates.length === 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          openCreateMessagePage({
                            type: 'home',
                            tab: 'messages',
                            messagesSubTab: 'saved',
                          })
                        }
                        className="px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Create First Message
                      </button>
                    )}
                  </div>
                ) : (
                  <div>
                    <div className="divide-y divide-slate-800/80">
                      {visibleTemplates.map(template => (
                        <article key={template.id} className="py-5 space-y-3">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <h3 className="text-sm font-semibold text-white">
                              {template.title}
                            </h3>
                            <div className="flex items-center gap-2 text-xs text-slate-400 tabular-nums">
                              <span>
                                Sender: <span className="text-slate-200 font-medium">{template.sender}</span>
                              </span>
                              <span className="text-slate-600">·</span>
                              <span>{formatDateTime(template.updatedAt)}</span>
                              <span className="text-slate-600">·</span>
                              <span>{template.body.length} chars</span>
                            </div>
                          </div>

                          <div className="text-[15px] text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                            {template.body}
                          </div>

                          <div className="pt-1 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                const firstProject = projects[0];
                                if (firstProject) {
                                  openSendToProjectPage(
                                    firstProject,
                                    {
                                      title: template.title,
                                      sender: template.sender,
                                      body: template.body,
                                    },
                                    { type: 'home', tab: 'messages', messagesSubTab: 'saved' }
                                  );
                                } else {
                                  openEditMessagePage(template, {
                                    type: 'home',
                                    tab: 'messages',
                                    messagesSubTab: 'saved',
                                  });
                                }
                              }}
                              className="text-emerald-400 hover:text-emerald-300 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
                            >
                              <Send className="w-3.5 h-3.5" />
                              Send
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openEditMessagePage(template, {
                                  type: 'home',
                                  tab: 'messages',
                                  messagesSubTab: 'saved',
                                })
                              }
                              className="text-slate-300 hover:text-white font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                              Edit / Resend
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDialog({ kind: 'template', template })}
                              className="text-slate-400 hover:text-rose-400 font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Delete
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>

                    {renderSeeMoreButton(
                      visibleTemplates.length,
                      filteredTemplates.length,
                      MESSAGES_STEP,
                      () => setVisibleTemplatesCount(c => c + MESSAGES_STEP),
                      'messages'
                    )}
                  </div>
                )}
              </div>
            )}

            {/* SUB-TAB 2B: SENT MESSAGES ACROSS PROJECTS (6 then See More +5) */}
            {messagesSubTab === 'sent' && (
              <div>
                <div className="py-3 border-b border-slate-800/60 flex flex-wrap items-center gap-3">
                  <div className="relative flex-1 min-w-[220px] max-w-md">
                    <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={sentSearch}
                      onChange={e => setSentSearch(e.target.value)}
                      placeholder="Search message text, project, recipient name or phone..."
                      className="w-full pl-9 pr-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <select
                    value={sentProjectFilter}
                    onChange={e => setSentProjectFilter(e.target.value)}
                    className="px-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                  >
                    <option value="ALL">All Projects</option>
                    {projects.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>

                  <select
                    value={sentStatusFilter}
                    onChange={e =>
                      setSentStatusFilter(e.target.value as 'ALL' | 'FAILED_ONLY' | 'DELIVERED')
                    }
                    className="px-3 py-2 rounded-md bg-slate-900/60 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="FAILED_ONLY">Has Failed Recipients</option>
                    <option value="DELIVERED">Fully Delivered</option>
                  </select>
                </div>

                {filteredSentMessages.length === 0 ? (
                  <div className="py-12 text-center space-y-3">
                    <History className="w-8 h-8 text-slate-600 mx-auto" />
                    <div className="text-sm font-semibold text-white">
                      {sentMessages.length === 0
                        ? 'No sent messages yet'
                        : 'No sent messages match your filters'}
                    </div>
                    <p className="text-xs text-slate-400 max-w-md mx-auto">
                      Sent broadcasts appear here with delivery counts, failed numbers, one-click retry for failed recipients, and edit &amp; resend controls.
                    </p>
                  </div>
                ) : (
                  <div>
                    <div className="divide-y divide-slate-800/80">
                      {visibleSentMessages.map(record => (
                        <SentMessageItem
                          key={record.id}
                          record={record}
                          showProjectName
                          isResendingFailed={resendingMessageId === record.id}
                          onResendFailed={handleResendToFailed}
                          onEditAndResend={rec =>
                            openEditAndResendSentMessage(rec, {
                              type: 'home',
                              tab: 'messages',
                              messagesSubTab: 'sent',
                            })
                          }
                          onSaveAsMessage={handleSaveSentRecordAsMessage}
                          onDelete={rec => setConfirmDialog({ kind: 'sent_message', record: rec })}
                          formatPhoneDisplay={formatPhoneDisplay}
                        />
                      ))}
                    </div>

                    {renderSeeMoreButton(
                      visibleSentMessages.length,
                      filteredSentMessages.length,
                      MESSAGES_STEP,
                      () => setVisibleSentCount(c => c + MESSAGES_STEP),
                      'messages'
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {renderConfirmDialog()}
    </div>
  );
};
