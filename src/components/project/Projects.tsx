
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
  ScheduledMessage,
  ScheduledMessageStatus,
} from '../../types';
import { formatDateTime } from '../../utils/formatters';
import { CloudflareApi } from '../../services/cloudflareApi';
import { sendBulkSms } from '../../services/beemService';
import { downloadProjectContactsPdf } from '../../services/pdfService';
import {
  FolderKanban, Plus, Search, X, Users, Edit2, Trash2, Download,
  ChevronDown, ChevronUp, MessageSquare, Send, Calendar, Clock,
  CheckCircle2, AlertTriangle, Loader2, Archive, RefreshCw, Copy,
  FileText, Phone, Palette, MoreVertical, CircleDot, Zap, Info,
  Ban, History, PlayCircle, FileDown, FileSpreadsheet, Upload,
} from 'lucide-react';

const PROJECTS_STORAGE_KEY = 'diocres_projects_v1';
const UNSYNCED_PROJECTS_KEY = 'diocres_unsynced_projects_v1';
const SYNCED_PROJECTS_KEY = 'diocres_synced_projects_v1';
const TEMPLATES_STORAGE_KEY = 'diocres_msg_templates_v1';
const SCHEDULED_STORAGE_KEY = 'diocres_scheduled_msgs_v1';

const loadLocalJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

// ─────────────────────────────────────────────────────────────
// Color maps (Tailwind — safe classes only, no dynamic string building)
// ─────────────────────────────────────────────────────────────
const COLOR_MAP: Record<ProjectColor, {
  border: string; bg: string; text: string; ring: string; solid: string; hover: string;
}> = {
  emerald: { border: 'border-emerald-500/30', bg: 'bg-emerald-500/10', text: 'text-emerald-400', ring: 'ring-emerald-500/40', solid: 'bg-emerald-600', hover: 'hover:bg-emerald-500' },
  blue:    { border: 'border-blue-500/30',    bg: 'bg-blue-500/10',    text: 'text-blue-400',    ring: 'ring-blue-500/40',    solid: 'bg-blue-600',    hover: 'hover:bg-blue-500' },
  amber:   { border: 'border-amber-500/30',   bg: 'bg-amber-500/10',   text: 'text-amber-400',   ring: 'ring-amber-500/40',   solid: 'bg-amber-600',   hover: 'hover:bg-amber-500' },
  violet:  { border: 'border-violet-500/30',  bg: 'bg-violet-500/10',  text: 'text-violet-400',  ring: 'ring-violet-500/40',  solid: 'bg-violet-600',  hover: 'hover:bg-violet-500' },
  rose:    { border: 'border-rose-500/30',    bg: 'bg-rose-500/10',    text: 'text-rose-400',    ring: 'ring-rose-500/40',    solid: 'bg-rose-600',    hover: 'hover:bg-rose-500' },
  cyan:    { border: 'border-cyan-500/30',    bg: 'bg-cyan-500/10',    text: 'text-cyan-400',    ring: 'ring-cyan-500/40',    solid: 'bg-cyan-600',    hover: 'hover:bg-cyan-500' },
};

const genId = (prefix: string) =>
  `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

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
  if (n.startsWith('255') && n.length === 12) return `0${n.slice(3, 6)} ${n.slice(6, 9)} ${n.slice(9)}`;
  return p;
};

const validatePhone = (p: string) => {
  const n = normalizePhone(p);
  return n.length === 12 && n.startsWith('255');
};

// ─────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────
type TabKey = 'projects' | 'messages' | 'schedule';

export const Projects: React.FC = () => {
  const { currentUser, dbState, addToast, logout } = useApp();

  const [activeTab, setActiveTab] = useState<TabKey>('projects');

  // Persisted data (synced with /api/projects when online + localStorage cache)
  const [projects, setProjects] = useState<Project[]>(() => loadLocalJson<Project[]>(PROJECTS_STORAGE_KEY, []));
  const [unsyncedProjectIds, setUnsyncedProjectIds] = useState<string[]>(() =>
    loadLocalJson<string[]>(UNSYNCED_PROJECTS_KEY, [])
  );
  const [templates, setTemplates] = useState<MessageTemplate[]>(() => loadLocalJson<MessageTemplate[]>(TEMPLATES_STORAGE_KEY, []));
  const [scheduled, setScheduled] = useState<ScheduledMessage[]>(() => loadLocalJson<ScheduledMessage[]>(SCHEDULED_STORAGE_KEY, []));

  const [loadingData, setLoadingData] = useState(false);
  const [savingProject, setSavingProject] = useState(false);
  const [savingContact, setSavingContact] = useState(false);
  const [syncingUnsynced, setSyncingUnsynced] = useState(false);
  const [authSyncNeeded, setAuthSyncNeeded] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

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
    } catch { /* ignore */ }
  };

  const isAuthErr = (err: any) =>
    err?.status === 401 ||
    String(err?.message || '').toLowerCase().includes('authentication required') ||
    String(err?.message || '').toLowerCase().includes('unauthorized');

  // Push a single local-only project + its contacts to Cloudflare D1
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
    setOpenProjectDetailId(prev => (prev === localProject.id ? finalProject.id : prev));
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

        // Preserve local-only projects that have never been synced to D1 yet
        const localOnly = currentLocal.filter(
          p => !cloudIds.has(p.id) && (currentUnsynced.has(p.id) || !previouslySyncedIds.has(p.id))
        );

        const nextUnsyncedIds = localOnly.map(p => p.id);
        setUnsyncedProjectIds(nextUnsyncedIds);
        recordSyncedIds(cloudProjects.map(p => p.id));
        setProjects([...localOnly, ...cloudProjects]);

        // Auto-push any local-only projects into D1 now that we are authenticated
        if (localOnly.length > 0) {
          let pushed = 0;
          for (const lp of localOnly) {
            try {
              await pushLocalProjectToDb(lp);
              pushed++;
            } catch {
              // Keep marked unsynced for manual retry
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

  // Sync projects from Cloudflare D1 API on mount
  useEffect(() => {
    fetchProjectsFromCloud(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try { localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects)); } catch { /* ignore */ }
  }, [projects]);

  useEffect(() => {
    try { localStorage.setItem(UNSYNCED_PROJECTS_KEY, JSON.stringify(unsyncedProjectIds)); } catch { /* ignore */ }
  }, [unsyncedProjectIds]);

  useEffect(() => {
    try { localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(templates)); } catch { /* ignore */ }
  }, [templates]);

  useEffect(() => {
    try { localStorage.setItem(SCHEDULED_STORAGE_KEY, JSON.stringify(scheduled)); } catch { /* ignore */ }
  }, [scheduled]);

  // Projects tab state
  const [projectSearch, setProjectSearch] = useState('');
  const [isProjectModalOpen, setIsProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [formProjectName, setFormProjectName] = useState('');
  const [formProjectDesc, setFormProjectDesc] = useState('');
  const [formProjectColor, setFormProjectColor] = useState<ProjectColor>('emerald');

  // Project detail modal
  const [openProjectDetailId, setOpenProjectDetailId] = useState<string | null>(null);
  const [contactFormOpen, setContactFormOpen] = useState(false);
  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [formContactName, setFormContactName] = useState('');
  const [formContactPhone, setFormContactPhone] = useState('');
  const [formContactNotes, setFormContactNotes] = useState('');

  // Excel import state
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const [importFileName, setImportFileName] = useState('');
  const [importRows, setImportRows] = useState<Array<{
    rowNum: number;
    name: string;
    phone: string;
    normalizedPhone: string;
    notes?: string;
    status: 'READY' | 'DUPLICATE' | 'INVALID';
    reason?: string;
  }>>([]);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isImportingContacts, setIsImportingContacts] = useState(false);

  // Delete confirmation
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [deletingContactId, setDeletingContactId] = useState<string | null>(null);

  // Messages tab state
  const [templateSearch, setTemplateSearch] = useState('');
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<MessageTemplate | null>(null);
  const [formTemplateTitle, setFormTemplateTitle] = useState('');
  const [formTemplateBody, setFormTemplateBody] = useState('');
  const [formTemplateSender, setFormTemplateSender] = useState<BeemSender>(BEEM_SENDERS[0]);
  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);

  // Schedule tab state
  const [scheduleProjectId, setScheduleProjectId] = useState<string>('');
  const [scheduleSender, setScheduleSender] = useState<BeemSender>(BEEM_SENDERS[0]);
  const [scheduleBody, setScheduleBody] = useState('');
  const [scheduleAt, setScheduleAt] = useState('');
  const [saveAsTemplate, setSaveAsTemplate] = useState(false);
  const [saveTemplateTitle, setSaveTemplateTitle] = useState('');

  // Scheduled list filters & edit/delete state
  const [scheduleStatusFilter, setScheduleStatusFilter] = useState<'ALL' | ScheduledMessageStatus>('ALL');
  const [editingScheduled, setEditingScheduled] = useState<ScheduledMessage | null>(null);
  const [formEditSchedProjectId, setFormEditSchedProjectId] = useState('');
  const [formEditSchedSender, setFormEditSchedSender] = useState<BeemSender>(BEEM_SENDERS[0]);
  const [formEditSchedBody, setFormEditSchedBody] = useState('');
  const [formEditSchedAt, setFormEditSchedAt] = useState('');
  const [deletingScheduledId, setDeletingScheduledId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Project detail lookups
  const openProject = useMemo(
    () => projects.find(p => p.id === openProjectDetailId) || null,
    [projects, openProjectDetailId]
  );

  // Filter projects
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

  // Filter templates
  const filteredTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      t => t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q)
    );
  }, [templates, templateSearch]);

  // Filtered scheduled messages
  const filteredScheduled = useMemo(() => {
    const list = scheduleStatusFilter === 'ALL'
      ? scheduled
      : scheduled.filter(s => s.status === scheduleStatusFilter);
    return [...list].sort((a, b) => {
      // Scheduled first (soonest first), then others newest first
      if (a.status === 'SCHEDULED' && b.status !== 'SCHEDULED') return -1;
      if (b.status === 'SCHEDULED' && a.status !== 'SCHEDULED') return 1;
      return new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime();
    });
  }, [scheduled, scheduleStatusFilter]);

  // ─────────────────────────────────────────────────────────
  // PROJECT CRUD (Phase 1 in-memory)
  // ─────────────────────────────────────────────────────────
  const openCreateProject = () => {
    setEditingProject(null);
    setFormProjectName('');
    setFormProjectDesc('');
    setFormProjectColor('emerald');
    setIsProjectModalOpen(true);
  };

  const openEditProject = (p: Project) => {
    setEditingProject(p);
    setFormProjectName(p.name);
    setFormProjectDesc(p.description || '');
    setFormProjectColor(p.color);
    setIsProjectModalOpen(true);
  };

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || savingProject) return;
    if (!formProjectName.trim()) {
      addToast({ type: 'error', title: 'Weka jina la project' });
      return;
    }

    const name = formProjectName.trim();
    const description = formProjectDesc.trim() || undefined;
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
            addToast({ type: 'success', title: 'Project updated in database' });
          } else {
            throw new Error('Failed to update project in database');
          }
        } catch (err: any) {
          if (err?.status === 404) {
            // Project only existed locally before — create it in D1 now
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
      } else {
        const localId = genId('proj');
        const ts = new Date().toISOString();
        const fallbackProject: Project = {
          id: localId,
          name,
          description,
          color: formProjectColor,
          contacts: [],
          createdAt: ts,
          updatedAt: ts,
          createdBy: currentUser.id,
        };

        try {
          const res = await CloudflareApi.createProject({
            id: localId,
            name,
            description,
            color: formProjectColor,
            createdBy: currentUser.id,
          });
          if (res?.success && res.project) {
            setProjects(prev => [res.project, ...prev]);
            recordSyncedIds([res.project.id]);
            setAuthSyncNeeded(false);
            setSyncError(null);
            addToast({ type: 'success', title: 'Project saved to database' });
          } else {
            throw new Error('Server did not confirm project creation');
          }
        } catch (err: any) {
          setProjects(prev => [fallbackProject, ...prev]);
          markProjectUnsynced(localId);
          if (isAuthErr(err)) setAuthSyncNeeded(true);
          setSyncError(err?.message || 'Failed to save project to database');
          addToast({
            type: 'error',
            title: 'Saved locally — not in database yet',
            description: err?.message || 'Sign out & sign in again or click Sync to DB.',
          });
        }
      }
      setIsProjectModalOpen(false);
    } finally {
      setSavingProject(false);
    }
  };

  const handleDeleteProject = async () => {
    if (!deletingProjectId) return;
    const idToDelete = deletingProjectId;
    setDeletingProjectId(null);

    try {
      await CloudflareApi.deleteProject(idToDelete);
      setProjects(prev => prev.filter(p => p.id !== idToDelete));
      unmarkProjectUnsynced(idToDelete);
      if (openProjectDetailId === idToDelete) setOpenProjectDetailId(null);
      setAuthSyncNeeded(false);
      addToast({ type: 'info', title: 'Project deleted from database' });
    } catch (err: any) {
      if (err?.status === 404 || unsyncedProjectIds.includes(idToDelete)) {
        setProjects(prev => prev.filter(p => p.id !== idToDelete));
        unmarkProjectUnsynced(idToDelete);
        if (openProjectDetailId === idToDelete) setOpenProjectDetailId(null);
        addToast({ type: 'info', title: 'Project deleted' });
      } else {
        if (isAuthErr(err)) setAuthSyncNeeded(true);
        addToast({
          type: 'error',
          title: 'Failed to delete project from database',
          description: err?.message || 'Please try again.',
        });
      }
    }
  };

  // ─────────────────────────────────────────────────────────
  // CONTACT CRUD (nested in project)
  // ─────────────────────────────────────────────────────────
  const resetContactForm = () => {
    setEditingContactId(null);
    setFormContactName('');
    setFormContactPhone('');
    setFormContactNotes('');
    setContactFormOpen(false);
  };

  const openAddContact = () => {
    setEditingContactId(null);
    setFormContactName('');
    setFormContactPhone('');
    setFormContactNotes('');
    setContactFormOpen(true);
  };

  const openEditContact = (c: ProjectContact) => {
    setEditingContactId(c.id);
    setFormContactName(c.name);
    setFormContactPhone(c.phone);
    setFormContactNotes(c.notes || '');
    setContactFormOpen(true);
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openProject || savingContact) return;
    if (!formContactName.trim()) {
      addToast({ type: 'error', title: 'Weka jina la mtu' });
      return;
    }
    if (!validatePhone(formContactPhone)) {
      addToast({ type: 'error', title: 'Namba si sahihi', description: 'Tumia mfano 0712345678 au 255712345678' });
      return;
    }
    const normalizedPhone = normalizePhone(formContactPhone);
    // Duplicate check
    const dup = openProject.contacts.find(
      c => normalizePhone(c.phone) === normalizedPhone && c.id !== editingContactId
    );
    if (dup) {
      addToast({ type: 'error', title: 'Namba imerudiwa', description: `${dup.name} ana namba hii tayari.` });
      return;
    }

    let projectId = openProject.id;
    const contactName = formContactName.trim();
    const contactNotes = formContactNotes.trim() || undefined;
    setSavingContact(true);

    try {
      // If parent project was local-only, sync parent project to D1 first
      if (unsyncedProjectIds.includes(projectId)) {
        try {
          const syncedProj = await pushLocalProjectToDb(openProject);
          projectId = syncedProj.id;
        } catch {
          // Will fall through and handle error cleanly below
        }
      }

      if (editingContactId) {
        const targetContactId = editingContactId;
        try {
          const res = await CloudflareApi.updateProjectContact(projectId, {
            contactId: targetContactId,
            name: contactName,
            phone: normalizedPhone,
            notes: contactNotes,
          });
          const savedContact: ProjectContact =
            res?.success && res.contact
              ? res.contact
              : {
                  id: targetContactId,
                  name: contactName,
                  phone: normalizedPhone,
                  notes: contactNotes,
                  createdAt: new Date().toISOString(),
                };
          setProjects(prev =>
            prev.map(p =>
              p.id === projectId
                ? {
                    ...p,
                    contacts: p.contacts.map(c => (c.id === targetContactId ? savedContact : c)),
                    updatedAt: new Date().toISOString(),
                  }
                : p
            )
          );
          setAuthSyncNeeded(false);
          addToast({ type: 'success', title: 'Contact updated in database' });
        } catch (err: any) {
          setProjects(prev =>
            prev.map(p =>
              p.id === projectId
                ? {
                    ...p,
                    contacts: p.contacts.map(c =>
                      c.id === targetContactId
                        ? { ...c, name: contactName, phone: normalizedPhone, notes: contactNotes }
                        : c
                    ),
                    updatedAt: new Date().toISOString(),
                  }
                : p
            )
          );
          markProjectUnsynced(projectId);
          if (isAuthErr(err)) setAuthSyncNeeded(true);
          addToast({
            type: 'error',
            title: 'Contact updated locally — DB sync failed',
            description: err?.message || 'Could not update contact in database.',
          });
        }
      } else {
        const localContactId = genId('ct');
        const fallbackContact: ProjectContact = {
          id: localContactId,
          name: contactName,
          phone: normalizedPhone,
          notes: contactNotes,
          createdAt: new Date().toISOString(),
        };

        try {
          const res = await CloudflareApi.addProjectContact(projectId, {
            id: localContactId,
            name: contactName,
            phone: normalizedPhone,
            notes: contactNotes,
            createdBy: currentUser?.id,
          });
          if (res?.success && res.contact) {
            setProjects(prev =>
              prev.map(p =>
                p.id === projectId
                  ? { ...p, contacts: [...p.contacts, res.contact], updatedAt: new Date().toISOString() }
                  : p
              )
            );
            setAuthSyncNeeded(false);
            addToast({ type: 'success', title: 'Contact saved to database' });
          } else {
            throw new Error('Failed to save contact');
          }
        } catch (err: any) {
          if (err?.status === 404) {
            // Parent project not in D1 yet — push project first, then add contact
            try {
              const syncedProj = await pushLocalProjectToDb(openProject);
              projectId = syncedProj.id;
              const retryRes = await CloudflareApi.addProjectContact(projectId, {
                id: localContactId,
                name: contactName,
                phone: normalizedPhone,
                notes: contactNotes,
                createdBy: currentUser?.id,
              });
              if (retryRes?.success && retryRes.contact) {
                setProjects(prev =>
                  prev.map(p =>
                    p.id === projectId
                      ? { ...p, contacts: [...p.contacts, retryRes.contact], updatedAt: new Date().toISOString() }
                      : p
                  )
                );
                addToast({ type: 'success', title: 'Project & contact saved to database' });
                resetContactForm();
                return;
              }
            } catch (retryErr: any) {
              err = retryErr;
            }
          }
          setProjects(prev =>
            prev.map(p =>
              p.id === projectId
                ? { ...p, contacts: [...p.contacts, fallbackContact], updatedAt: new Date().toISOString() }
                : p
            )
          );
          markProjectUnsynced(projectId);
          if (isAuthErr(err)) setAuthSyncNeeded(true);
          addToast({
            type: 'error',
            title: 'Contact saved locally — DB sync failed',
            description: err?.message || 'Could not reach database.',
          });
        }
      }
      resetContactForm();
    } finally {
      setSavingContact(false);
    }
  };

  const handleDeleteContact = async () => {
    if (!openProject || !deletingContactId) return;
    const projectId = openProject.id;
    const contactId = deletingContactId;
    setDeletingContactId(null);

    try {
      await CloudflareApi.deleteProjectContact(projectId, contactId);
      setProjects(prev =>
        prev.map(p =>
          p.id === projectId
            ? { ...p, contacts: p.contacts.filter(c => c.id !== contactId), updatedAt: new Date().toISOString() }
            : p
        )
      );
      addToast({ type: 'info', title: 'Contact removed from database' });
    } catch (err: any) {
      if (err?.status === 404 || unsyncedProjectIds.includes(projectId)) {
        setProjects(prev =>
          prev.map(p =>
            p.id === projectId
              ? { ...p, contacts: p.contacts.filter(c => c.id !== contactId), updatedAt: new Date().toISOString() }
              : p
          )
        );
        addToast({ type: 'info', title: 'Contact removed' });
      } else {
        if (isAuthErr(err)) setAuthSyncNeeded(true);
        addToast({
          type: 'error',
          title: 'Failed to delete contact from database',
          description: err?.message || 'Please try again.',
        });
      }
    }
  };

  // ─────────────────────────────────────────────────────────
  // EXCEL IMPORT contacts (.xlsx / .xls / .csv)
  // ─────────────────────────────────────────────────────────
  const handleDownloadExcelTemplate = () => {
    const sampleRows = [
      { Name: 'Juma Hassan', Phone: '0712345678', Notes: 'Mteja wa kudumu' },
      { Name: 'Amina Ally', Phone: '255754123456', Notes: 'VIP' },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    ws['!cols'] = [{ wch: 24 }, { wch: 18 }, { wch: 26 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Contacts');
    XLSX.writeFile(wb, 'project_contacts_template.xlsx');
    addToast({ type: 'success', title: 'Excel template imepakuliwa' });
  };

  const cellToString = (val: unknown): string => {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') {
      return Number.isFinite(val) ? Math.round(val).toString() : '';
    }
    return String(val).trim();
  };

  const handleExcelFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !openProject) return;

    if (file.size > 5 * 1024 * 1024) {
      addToast({ type: 'error', title: 'Faili ni kubwa mno', description: 'Tumia faili isiyozidi 5MB.' });
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        addToast({ type: 'error', title: 'Faili tupu', description: 'Hakuna karatasi (sheet) ndani ya faili.' });
        return;
      }

      const sheet = workbook.Sheets[firstSheetName];
      const matrix = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' })
        .filter(row => Array.isArray(row) && row.some(cell => cellToString(cell) !== ''));

      if (matrix.length === 0) {
        addToast({ type: 'error', title: 'Hakuna data', description: 'Faili la Excel halina majina wala namba.' });
        return;
      }

      if (matrix.length > 5001) {
        addToast({ type: 'error', title: 'Safu nyingi mno', description: 'Weka chini ya contacts 5,000 kwa faili moja.' });
        return;
      }

      const NAME_KEYS = ['name', 'jina', 'full name', 'fullname', 'customer', 'mteja', 'contact name', 'person', 'majina'];
      const PHONE_KEYS = ['phone', 'simu', 'namba', 'namba ya simu', 'number', 'phone number', 'mobile', 'tel', 'telephone', 'contact', 'mawasiliano', 'whatsapp'];
      const NOTES_KEYS = ['notes', 'note', 'maelezo', 'comment', 'remarks', 'description', 'kumbukumbu'];

      const firstRowNorm = matrix[0].map(c => cellToString(c).toLowerCase().replace(/[_-]+/g, ' ').trim());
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

      const existingPhones = new Set(openProject.contacts.map(c => normalizePhone(c.phone)));
      const seenInFile = new Set<string>();

      const startIdx = hasHeader ? 1 : 0;
      const parsed: typeof importRows = [];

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
            reason: 'Invalid phone number',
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
        addToast({ type: 'error', title: 'Hakuna contacts zilizopatikana', description: 'Hakikisha Excel ina safu za Name na Phone.' });
        return;
      }

      setImportFileName(file.name);
      setImportRows(parsed);
      setIsImportModalOpen(true);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Imeshindikana kusoma Excel',
        description: err?.message || 'Hakikisha faili ni .xlsx, .xls au .csv sahihi.',
      });
    }
  };

  const handleConfirmExcelImport = async () => {
    if (!openProject || isImportingContacts) return;
    const readyRows = importRows.filter(r => r.status === 'READY');
    if (readyRows.length === 0) {
      setIsImportModalOpen(false);
      return;
    }

    setIsImportingContacts(true);
    let projectId = openProject.id;
    const projectName = openProject.name;
    const ts = new Date().toISOString();

    try {
      // Ensure parent project exists in D1 first if it was local-only
      if (unsyncedProjectIds.includes(projectId)) {
        try {
          const syncedProj = await pushLocalProjectToDb(openProject);
          projectId = syncedProj.id;
        } catch {
          // Proceed and report DB failure clearly below
        }
      }

      const addedContacts: ProjectContact[] = [];
      let dbSavedCount = 0;
      let dbFailedCount = 0;
      let firstErr = '';

      // Upload in controlled batches of 5 to respect Cloudflare D1 concurrency
      const BATCH_SIZE = 5;
      for (let i = 0; i < readyRows.length; i += BATCH_SIZE) {
        const chunk = readyRows.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(
          chunk.map(async (r, idx) => {
            const localId = `${genId('ct')}_${i + idx}`;
            const phone = r.normalizedPhone || normalizePhone(r.phone);
            try {
              const res = await CloudflareApi.addProjectContact(projectId, {
                id: localId,
                name: r.name,
                phone,
                notes: r.notes,
                createdBy: currentUser?.id,
              });
              if (res?.success && res.contact) {
                return { ok: true as const, contact: res.contact as ProjectContact };
              }
              throw new Error('Server rejected contact');
            } catch (err: any) {
              return {
                ok: false as const,
                err,
                contact: {
                  id: localId,
                  name: r.name,
                  phone,
                  notes: r.notes,
                  createdAt: ts,
                } as ProjectContact,
              };
            }
          })
        );

        for (const item of results) {
          addedContacts.push(item.contact);
          if (item.ok) {
            dbSavedCount++;
          } else {
            dbFailedCount++;
            if (!firstErr) firstErr = item.err?.message || 'Database error';
            if (isAuthErr(item.err)) setAuthSyncNeeded(true);
          }
        }
      }

      setProjects(prev =>
        prev.map(p =>
          p.id === projectId
            ? { ...p, contacts: [...p.contacts, ...addedContacts], updatedAt: new Date().toISOString() }
            : p
        )
      );

      if (dbFailedCount > 0) {
        markProjectUnsynced(projectId);
        setSyncError(firstErr);
        addToast({
          type: dbSavedCount > 0 ? 'info' : 'error',
          title:
            dbSavedCount > 0
              ? `${dbSavedCount} saved to DB, ${dbFailedCount} local only`
              : `${readyRows.length} contacts saved locally — DB sync failed`,
          description: firstErr || 'Check your connection or sign in again.',
        });
      } else {
        setAuthSyncNeeded(false);
        const skippedCount = importRows.length - readyRows.length;
        addToast({
          type: 'success',
          title: `${dbSavedCount} contacts saved to database`,
          description:
            skippedCount > 0
              ? `${skippedCount} skipped (duplicates or invalid).`
              : `Added to "${projectName}".`,
        });
      }
    } finally {
      setIsImportingContacts(false);
      setIsImportModalOpen(false);
      setImportRows([]);
      setImportFileName('');
    }
  };

  // ─────────────────────────────────────────────────────────
  // EXPORT contacts (CSV / PDF)
  // ─────────────────────────────────────────────────────────
  const handleExportCSV = () => {
    if (!openProject) return;
    const rows = [
      ['Name', 'Phone', 'Notes'],
      ...openProject.contacts.map(c => [c.name, c.phone, c.notes || '']),
    ];
    const csv = rows.map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${openProject.name.replace(/\s+/g, '_')}_contacts.csv`;
    a.click();
    URL.revokeObjectURL(url);
    addToast({ type: 'success', title: 'CSV imepakuliwa' });
  };

  const handleExportPDF = async () => {
    if (!openProject) return;
    try {
      const res = await downloadProjectContactsPdf({
        project: openProject,
        settings: dbState.settings,
      });
      if (res.success) {
        addToast({ type: 'success', title: 'PDF imepakuliwa' });
      } else {
        addToast({ type: 'error', title: 'Imeshindikana kutengeneza PDF', description: res.error });
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Hitilafu ya PDF', description: err?.message || 'Imeshindikana kutengeneza PDF.' });
    }
  };

  // ─────────────────────────────────────────────────────────
  // MESSAGE TEMPLATE CRUD
  // ─────────────────────────────────────────────────────────
  const openCreateTemplate = () => {
    setEditingTemplate(null);
    setFormTemplateTitle('');
    setFormTemplateBody('');
    setFormTemplateSender(BEEM_SENDERS[0]);
    setIsTemplateModalOpen(true);
  };

  const openEditTemplate = (t: MessageTemplate) => {
    setEditingTemplate(t);
    setFormTemplateTitle(t.title);
    setFormTemplateBody(t.body);
    setFormTemplateSender(t.sender);
    setIsTemplateModalOpen(true);
  };

  const handleSaveTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    if (!formTemplateTitle.trim() || !formTemplateBody.trim()) {
      addToast({ type: 'error', title: 'Weka title na body' });
      return;
    }
    if (editingTemplate) {
      // TODO Phase 2: PUT /api/message-templates/:id
      setTemplates(prev =>
        prev.map(t =>
          t.id === editingTemplate.id
            ? { ...t, title: formTemplateTitle.trim(), body: formTemplateBody.trim(), sender: formTemplateSender, updatedAt: new Date().toISOString() }
            : t
        )
      );
      addToast({ type: 'success', title: 'Message updated' });
    } else {
      // TODO Phase 2: POST /api/message-templates
      const newT: MessageTemplate = {
        id: genId('tpl'),
        title: formTemplateTitle.trim(),
        body: formTemplateBody.trim(),
        sender: formTemplateSender,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: currentUser.id,
      };
      setTemplates(prev => [newT, ...prev]);
      addToast({ type: 'success', title: 'Message saved' });
    }
    setIsTemplateModalOpen(false);
  };

  const handleDeleteTemplate = () => {
    if (!deletingTemplateId) return;
    // TODO Phase 2: DELETE /api/message-templates/:id
    setTemplates(prev => prev.filter(t => t.id !== deletingTemplateId));
    setDeletingTemplateId(null);
    addToast({ type: 'info', title: 'Message deleted' });
  };

  const handleReuseTemplate = (t: MessageTemplate) => {
    setScheduleSender(t.sender);
    setScheduleBody(t.body);
    setSaveTemplateTitle(t.title);
    setActiveTab('schedule');
    addToast({ type: 'info', title: 'Template copied to composer' });
  };

  // ─────────────────────────────────────────────────────────
  // SCHEDULE
  // ─────────────────────────────────────────────────────────
  const minScheduleISO = useMemo(() => {
    const d = new Date(now + 60 * 1000); // 1 min buffer
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }, [now]);

  const selectedProjectForSchedule = useMemo(
    () => projects.find(p => p.id === scheduleProjectId) || null,
    [projects, scheduleProjectId]
  );

  const handleScheduleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    if (!selectedProjectForSchedule) {
      addToast({ type: 'error', title: 'Chagua project' });
      return;
    }
    if (selectedProjectForSchedule.contacts.length === 0) {
      addToast({ type: 'error', title: 'Project haina contacts', description: 'Ongeza watu kwenye project kwanza.' });
      return;
    }
    if (!scheduleBody.trim()) {
      addToast({ type: 'error', title: 'Andika ujumbe' });
      return;
    }
    if (!scheduleAt) {
      addToast({ type: 'error', title: 'Chagua tarehe na saa' });
      return;
    }
    const schedTime = new Date(scheduleAt).getTime();
    if (schedTime < now + 60 * 1000) {
      addToast({ type: 'error', title: 'Muda mdogo mno', description: 'Chagua angalau dakika 1 mbele.' });
      return;
    }

    if (saveAsTemplate && saveTemplateTitle.trim()) {
      // TODO Phase 2: POST /api/message-templates
      const newT: MessageTemplate = {
        id: genId('tpl'),
        title: saveTemplateTitle.trim(),
        body: scheduleBody.trim(),
        sender: scheduleSender,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: currentUser.id,
      };
      setTemplates(prev => [newT, ...prev]);
    }

    // TODO Phase 2: POST /api/scheduled-messages
    const newScheduled: ScheduledMessage = {
      id: genId('sch'),
      projectId: selectedProjectForSchedule.id,
      projectName: selectedProjectForSchedule.name,
      sender: scheduleSender,
      body: scheduleBody.trim(),
      scheduledAt: new Date(scheduleAt).toISOString(),
      status: 'SCHEDULED',
      stats: { total: selectedProjectForSchedule.contacts.length, sent: 0, failed: 0 },
      createdAt: new Date().toISOString(),
      createdBy: currentUser.id,
    };
    setScheduled(prev => [newScheduled, ...prev]);

    addToast({
      type: 'success',
      title: 'Ujumbe umeandaliwa',
      description: `${selectedProjectForSchedule.contacts.length} watu watapokea ujumbe kwa muda uliowekwa.`,
    });

    // Reset form
    setScheduleBody('');
    setScheduleAt('');
    setSaveAsTemplate(false);
    setSaveTemplateTitle('');
  };

  const handleCancelSchedule = (id: string) => {
    setScheduled(prev => prev.map(s => (s.id === id ? { ...s, status: 'CANCELLED' as ScheduledMessageStatus } : s)));
    addToast({ type: 'info', title: 'Schedule cancelled' });
  };

  const toLocalDateTimeInput = (iso: string) => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const openEditScheduled = (sm: ScheduledMessage) => {
    setEditingScheduled(sm);
    setFormEditSchedProjectId(sm.projectId);
    setFormEditSchedSender(sm.sender);
    setFormEditSchedBody(sm.body);
    setFormEditSchedAt(toLocalDateTimeInput(sm.scheduledAt));
  };

  const handleSaveEditedScheduled = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingScheduled) return;
    const proj = projects.find(p => p.id === formEditSchedProjectId);
    if (!proj) {
      addToast({ type: 'error', title: 'Chagua project' });
      return;
    }
    if (!formEditSchedBody.trim()) {
      addToast({ type: 'error', title: 'Andika ujumbe' });
      return;
    }
    if (!formEditSchedAt) {
      addToast({ type: 'error', title: 'Chagua tarehe na saa' });
      return;
    }

    setScheduled(prev =>
      prev.map(s =>
        s.id === editingScheduled.id
          ? {
              ...s,
              projectId: proj.id,
              projectName: proj.name,
              sender: formEditSchedSender,
              body: formEditSchedBody.trim(),
              scheduledAt: new Date(formEditSchedAt).toISOString(),
              status: s.status === 'CANCELLED' ? 'SCHEDULED' : s.status,
              stats: { ...s.stats, total: proj.contacts.length },
            }
          : s
      )
    );
    setEditingScheduled(null);
    addToast({ type: 'success', title: 'Scheduled message updated' });
  };

  const handleDeleteScheduled = () => {
    if (!deletingScheduledId) return;
    setScheduled(prev => prev.filter(s => s.id !== deletingScheduledId));
    setDeletingScheduledId(null);
    addToast({ type: 'info', title: 'Scheduled message deleted' });
  };

  const handleRetryFailed = async (id: string) => {
    const target = scheduled.find(s => s.id === id);
    if (!target) return;

    addToast({
      type: 'info',
      title: 'Inatuma ujumbe...',
      description: `Inatuma tena kwa mradi "${target.projectName}".`,
    });

    const res = await sendBulkSms({
      projectId: target.projectId,
      sender: target.sender,
      body: target.body,
    });

    if (res.success && res.stats) {
      setScheduled(prev =>
        prev.map(s =>
          s.id === id
            ? {
                ...s,
                status: res.status || 'SENT',
                stats: res.stats!,
                results: res.results,
              }
            : s
        )
      );
      addToast({
        type: res.stats.failed === 0 ? 'success' : 'info',
        title: 'Ujumbe umetumwa',
        description: res.message || `${res.stats.sent}/${res.stats.total} imetumwa.`,
      });
    } else {
      addToast({
        type: 'error',
        title: 'Imeshindikana kutuma',
        description: res.error || 'Hitilafu ya kutuma SMS.',
      });
    }
  };

  // ─────────────────────────────────────────────────────────
  // RENDER HELPERS
  // ─────────────────────────────────────────────────────────
  const renderCountdown = (isoDate: string) => {
    const diff = new Date(isoDate).getTime() - now;
    if (diff <= 0) return 'Due now';
    const sec = Math.floor(diff / 1000);
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  };

  const statusBadge = (status: ScheduledMessageStatus) => {
    const base = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border';
    switch (status) {
      case 'SCHEDULED': return <span className={`${base} bg-blue-500/10 text-blue-300 border-blue-500/30`}><Clock className="w-3 h-3" /> Scheduled</span>;
      case 'SENT':      return <span className={`${base} bg-emerald-500/10 text-emerald-300 border-emerald-500/30`}><CheckCircle2 className="w-3 h-3" /> Sent</span>;
      case 'PARTIAL':   return <span className={`${base} bg-amber-500/10 text-amber-300 border-amber-500/30`}><AlertTriangle className="w-3 h-3" /> Partial</span>;
      case 'FAILED':    return <span className={`${base} bg-rose-500/10 text-rose-300 border-rose-500/30`}><X className="w-3 h-3" /> Failed</span>;
      case 'CANCELLED': return <span className={`${base} bg-slate-700 text-slate-300 border-slate-600`}><Ban className="w-3 h-3" /> Cancelled</span>;
    }
  };

  // Access guard: Admin OR Seller with canManageProjects permission
  if (!currentUser || (currentUser.role !== 'ADMIN' && !currentUser.permissions?.canManageProjects)) {
    return null;
  }

  // ─────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────
  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100">
      {/* Header */}
      <header className="p-4 bg-slate-900/90 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-blue-500/10 text-blue-400 border border-blue-500/20">
            <FolderKanban className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-white">Projects & Broadcast</h1>
            <p className="text-xs text-slate-400">Manage projects, contacts, and scheduled SMS broadcasts</p>
          </div>
        </div>

        {activeTab === 'projects' && (
          <div className="flex items-center gap-2 flex-wrap">
            {unsyncedProjectIds.length > 0 && (
              <button
                onClick={handleSyncAllUnsynced}
                disabled={syncingUnsynced}
                className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition disabled:opacity-50"
                title="Push local unsynced projects to Cloudflare D1"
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
              onClick={() => fetchProjectsFromCloud(true)}
              disabled={loadingData}
              className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50"
              title="Refresh projects from database"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button onClick={openCreateProject}
              className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition">
              <Plus className="w-4 h-4" /> New Project
            </button>
          </div>
        )}
        {activeTab === 'messages' && (
          <button onClick={openCreateTemplate}
            className="px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition">
            <Plus className="w-4 h-4" /> New Message
          </button>
        )}
      </header>

      {/* Tabs */}
      <div className="px-4 pt-4 shrink-0">
        <div className="flex items-center gap-1.5 p-1 bg-slate-900 rounded-lg border border-slate-800 text-xs w-fit">
          <button
            onClick={() => setActiveTab('projects')}
            className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition ${
              activeTab === 'projects' ? 'bg-slate-800 text-white shadow-xs' : 'text-slate-400 hover:text-white'
            }`}
          >
            <FolderKanban className="w-3.5 h-3.5" /> Projects ({projects.length})
          </button>
          <button
            onClick={() => setActiveTab('messages')}
            className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition ${
              activeTab === 'messages' ? 'bg-violet-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" /> Messages ({templates.length})
          </button>
          <button
            onClick={() => setActiveTab('schedule')}
            className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition ${
              activeTab === 'schedule' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Send className="w-3.5 h-3.5" /> Schedule Send ({scheduled.filter(s => s.status === 'SCHEDULED').length})
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">

        {/* ═══════════════════════════════════════════════
            PROJECTS TAB
        ═══════════════════════════════════════════════ */}
        {activeTab === 'projects' && (
          <>
            {authSyncNeeded && (
              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-amber-300">Database sign-in required</div>
                    <div className="text-[11px] text-amber-200/80 mt-0.5">
                      Your session does not have a live database token yet. Sign out and sign in again so projects and contacts save directly to the database.
                    </div>
                  </div>
                </div>
                <button
                  onClick={logout}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold transition shrink-0"
                >
                  Sign Out &amp; Sign In Again
                </button>
              </div>
            )}

            {!authSyncNeeded && syncError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{syncError}</span>
                </div>
                <button
                  onClick={() => fetchProjectsFromCloud(true)}
                  className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold transition"
                >
                  Retry
                </button>
              </div>
            )}

            {/* Search */}
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Search projects, contacts, phones..."
                value={projectSearch}
                onChange={e => setProjectSearch(e.target.value)}
                className="w-full bg-slate-900 text-xs text-white pl-9 pr-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
              />
              {projectSearch && (
                <button onClick={() => setProjectSearch('')} className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {filteredProjects.length === 0 ? (
              <div className="py-16 text-center text-slate-500 border border-dashed border-slate-800 rounded-2xl">
                <FolderKanban className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <div className="font-medium text-slate-400 text-sm">Hakuna projects bado</div>
                <div className="text-xs text-slate-600 mt-1">Bonyeza "New Project" kuanza.</div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredProjects.map(p => {
                  const c = COLOR_MAP[p.color] || COLOR_MAP.emerald;
                  const isUnsynced = unsyncedProjectIds.includes(p.id);
                  return (
                    <div
                      key={p.id}
                      className={`group relative bg-slate-900 border ${c.border} rounded-2xl p-4 hover:bg-slate-900/70 transition cursor-pointer`}
                      onClick={() => setOpenProjectDetailId(p.id)}
                    >
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2">
                          <div className={`p-2 rounded-lg ${c.bg} ${c.text} border ${c.border}`}>
                            <FolderKanban className="w-4 h-4" />
                          </div>
                          {isUnsynced && (
                            <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[10px] font-semibold">
                              Local only
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1"
                          onClick={e => e.stopPropagation()}>
                          <button
                            onClick={() => openEditProject(p)}
                            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold flex items-center gap-1 transition"
                            title="Edit project"
                          >
                            <Edit2 className="w-3 h-3" /> Edit
                          </button>
                          <button
                            onClick={() => setDeletingProjectId(p.id)}
                            className="px-2 py-1 rounded bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white text-[10px] font-semibold flex items-center gap-1 transition"
                            title="Delete project"
                          >
                            <Trash2 className="w-3 h-3" /> Delete
                          </button>
                        </div>
                      </div>
                      <h3 className="font-bold text-sm text-white truncate">{p.name}</h3>
                      {p.description && <p className="text-[11px] text-slate-500 mt-0.5 truncate">{p.description}</p>}
                      <div className="flex items-center gap-3 mt-3 pt-3 border-t border-slate-800">
                        <div className="flex items-center gap-1 text-xs text-slate-400">
                          <Users className={`w-3.5 h-3.5 ${c.text}`} />
                          <span className="font-mono font-semibold text-slate-200">{p.contacts.length}</span>
                          <span className="text-slate-500">contacts</span>
                        </div>
                        <div className="flex-1" />
                        <span className="text-[10px] text-slate-600">{formatDateTime(p.updatedAt).slice(0, 10)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* ═══════════════════════════════════════════════
            MESSAGES TAB
        ═══════════════════════════════════════════════ */}
        {activeTab === 'messages' && (
          <>
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Search messages..."
                value={templateSearch}
                onChange={e => setTemplateSearch(e.target.value)}
                className="w-full bg-slate-900 text-xs text-white pl-9 pr-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-violet-500"
              />
            </div>

            {filteredTemplates.length === 0 ? (
              <div className="py-16 text-center text-slate-500 border border-dashed border-slate-800 rounded-2xl">
                <MessageSquare className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <div className="font-medium text-slate-400 text-sm">Hakuna messages bado</div>
                <div className="text-xs text-slate-600 mt-1">Bonyeza "New Message" kuunda template.</div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {filteredTemplates.map(t => (
                  <div key={t.id} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 className="font-bold text-sm text-white truncate">{t.title}</h3>
                        <div className="flex items-center gap-1.5 mt-1">
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-300 border border-blue-500/20 text-[9px] font-semibold">
                            <MessageSquare className="w-2.5 h-2.5" /> {t.sender}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button onClick={() => handleReuseTemplate(t)}
                          className="px-2 py-1 rounded bg-violet-600 hover:bg-violet-500 text-white text-[10px] font-semibold flex items-center gap-1 transition" title="Use in composer">
                          <Copy className="w-3 h-3" /> Use
                        </button>
                        <button onClick={() => openEditTemplate(t)}
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold flex items-center gap-1 transition" title="Edit message">
                          <Edit2 className="w-3 h-3" /> Edit
                        </button>
                        <button onClick={() => setDeletingTemplateId(t.id)}
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white text-[10px] font-semibold flex items-center gap-1 transition" title="Delete message">
                          <Trash2 className="w-3 h-3" /> Delete
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-400 line-clamp-3 whitespace-pre-wrap">{t.body}</p>
                    <div className="text-[10px] text-slate-600 pt-2 border-t border-slate-800">
                      {formatDateTime(t.updatedAt)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* ═══════════════════════════════════════════════
            SCHEDULE TAB
        ═══════════════════════════════════════════════ */}
        {activeTab === 'schedule' && (
          <>
            {/* Compose */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <h2 className="font-bold text-sm text-white mb-3 flex items-center gap-2">
                <Zap className="w-4 h-4 text-emerald-400" /> Compose & Schedule
              </h2>
              <form onSubmit={handleScheduleSend} className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Project *</label>
                    <select
                      value={scheduleProjectId}
                      onChange={e => setScheduleProjectId(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="">— Select project —</option>
                      {projects.map(p => (
                        <option key={p.id} value={p.id}>{p.name} ({p.contacts.length} contacts)</option>
                      ))}
                    </select>
                    {selectedProjectForSchedule && selectedProjectForSchedule.contacts.length === 0 && (
                      <p className="text-[10px] text-rose-400 mt-1">Project hii haina contacts. Ongeza kwanza.</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Sender *</label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {BEEM_SENDERS.map(s => (
                        <button key={s} type="button"
                          onClick={() => setScheduleSender(s)}
                          className={`py-2 px-1 rounded-lg border text-[10px] font-semibold text-center transition ${
                            scheduleSender === s
                              ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                          }`}>
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center justify-between">
                    <span>Message body *</span>
                    <span className="text-[10px] text-slate-500">Use <code className="bg-slate-800 px-1 rounded">{'{name}'}</code> for recipient name</span>
                  </label>
                  <textarea
                    rows={5}
                    value={scheduleBody}
                    onChange={e => setScheduleBody(e.target.value)}
                    placeholder={`Habari {name}, tunakukumbusha mkutano wetu kesho saa 10 asubuhi...`}
                    className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500 resize-none font-mono"
                  />
                  {scheduleBody && (
                    <div className="text-[10px] text-slate-500 mt-1">
                      {scheduleBody.length} chars · {selectedProjectForSchedule ? selectedProjectForSchedule.contacts.length : 0} recipients
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Schedule at * <span className="text-slate-500 font-normal">(min +1 min)</span></label>
                    <input
                      type="datetime-local"
                      value={scheduleAt}
                      min={minScheduleISO}
                      onChange={e => setScheduleAt(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center gap-2">
                      <input type="checkbox" checked={saveAsTemplate} onChange={e => setSaveAsTemplate(e.target.checked)} />
                      Save as template
                    </label>
                    {saveAsTemplate && (
                      <input
                        type="text"
                        value={saveTemplateTitle}
                        onChange={e => setSaveTemplateTitle(e.target.value)}
                        placeholder="Template title"
                        className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-violet-500"
                      />
                    )}
                  </div>
                </div>

                <div className="flex justify-end">
                  <button type="submit"
                    className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow flex items-center gap-2">
                    <Send className="w-4 h-4" /> Schedule Send
                  </button>
                </div>
              </form>
            </div>

            {/* Scheduled list */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-slate-800 flex items-center justify-between gap-2">
                <h2 className="font-bold text-sm text-white flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-blue-400" /> Scheduled Messages
                </h2>
                <select
                  value={scheduleStatusFilter}
                  onChange={e => setScheduleStatusFilter(e.target.value as any)}
                  className="bg-slate-950 text-xs text-white px-2.5 py-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
                >
                  <option value="ALL">All statuses</option>
                  <option value="SCHEDULED">Scheduled</option>
                  <option value="SENT">Sent</option>
                  <option value="PARTIAL">Partial</option>
                  <option value="FAILED">Failed</option>
                  <option value="CANCELLED">Cancelled</option>
                </select>
              </div>

              {filteredScheduled.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  <Clock className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <div className="text-xs">No scheduled messages</div>
                </div>
              ) : (
                <div className="divide-y divide-slate-800/60">
                  {filteredScheduled.map(sm => (
                    <div key={sm.id} className="p-4 hover:bg-slate-950/30">
                      <div className="flex items-start justify-between gap-3 mb-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            {statusBadge(sm.status)}
                            <span className="font-semibold text-xs text-white truncate">{sm.projectName}</span>
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-300 border border-blue-500/20 text-[9px] font-semibold">
                              {sm.sender}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-1 line-clamp-2 whitespace-pre-wrap">{sm.body}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[10px] text-slate-500">{formatDateTime(sm.scheduledAt)}</div>
                          {sm.status === 'SCHEDULED' && (
                            <div className="text-[10px] text-blue-300 font-mono mt-0.5">
                              ⏱ {renderCountdown(sm.scheduledAt)}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-slate-800/60">
                        <div className="flex items-center gap-3 text-[10px] text-slate-500">
                          <span><Users className="w-3 h-3 inline" /> {sm.stats.total}</span>
                          {sm.stats.sent > 0 && <span className="text-emerald-400"><CheckCircle2 className="w-3 h-3 inline" /> {sm.stats.sent}</span>}
                          {sm.stats.failed > 0 && <span className="text-rose-400"><AlertTriangle className="w-3 h-3 inline" /> {sm.stats.failed}</span>}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {sm.status !== 'SENT' && (
                            <button onClick={() => openEditScheduled(sm)}
                              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold flex items-center gap-1 transition"
                              title="Edit scheduled message">
                              <Edit2 className="w-3 h-3" /> Edit
                            </button>
                          )}
                          {sm.status === 'SCHEDULED' && (
                            <button onClick={() => handleCancelSchedule(sm.id)}
                              className="px-2 py-1 rounded bg-slate-800 hover:bg-amber-600 text-slate-300 hover:text-white text-[10px] font-semibold flex items-center gap-1 transition">
                              <Ban className="w-3 h-3" /> Cancel
                            </button>
                          )}
                          {(sm.status === 'PARTIAL' || sm.status === 'FAILED') && (
                            <button onClick={() => handleRetryFailed(sm.id)}
                              className="px-2 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-semibold flex items-center gap-1 transition">
                              <RefreshCw className="w-3 h-3" /> Retry failed
                            </button>
                          )}
                          {sm.results && sm.results.length > 0 && (
                            <button
                              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold flex items-center gap-1 transition"
                              title="View results"
                              onClick={() => {
                                const failed = sm.results!.filter(r => !r.success);
                                addToast({
                                  type: failed.length ? 'info' : 'success',
                                  title: `${sm.stats.sent} sent, ${sm.stats.failed} failed`,
                                  description: failed.length ? `Failed: ${failed.map(f => f.name).slice(0, 3).join(', ')}${failed.length > 3 ? '...' : ''}` : 'All delivered.',
                                });
                              }}
                            >
                              <History className="w-3 h-3" /> Results
                            </button>
                          )}
                          <button onClick={() => setDeletingScheduledId(sm.id)}
                            className="px-2 py-1 rounded bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white text-[10px] font-semibold flex items-center gap-1 transition"
                            title="Delete message">
                            <Trash2 className="w-3 h-3" /> Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* ═══════════════════════════════════════════════
          MODAL: PROJECT CREATE / EDIT
      ═══════════════════════════════════════════════ */}
      {isProjectModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-bold text-sm text-white flex items-center gap-2">
                <FolderKanban className="w-4 h-4 text-blue-400" />
                {editingProject ? 'Edit Project' : 'New Project'}
              </h3>
              <button onClick={() => setIsProjectModalOpen(false)} className="text-slate-400 hover:text-white p-1 rounded">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveProject} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Project name *</label>
                <input type="text" required value={formProjectName} onChange={e => setFormProjectName(e.target.value)}
                  placeholder="Mfano: Wateja wa Duka, Wanachama wa Saccos..."
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Description</label>
                <input type="text" value={formProjectDesc} onChange={e => setFormProjectDesc(e.target.value)}
                  placeholder="Optional"
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center gap-1">
                  <Palette className="w-3 h-3" /> Color
                </label>
                <div className="flex items-center gap-2">
                  {PROJECT_COLORS.map(color => {
                    const c = COLOR_MAP[color];
                    return (
                      <button key={color} type="button" onClick={() => setFormProjectColor(color)}
                        className={`w-8 h-8 rounded-lg ${c.solid} ${formProjectColor === color ? 'ring-2 ring-offset-2 ring-offset-slate-900 ' + c.ring : 'opacity-60 hover:opacity-100'} transition`}
                        title={color}
                      />
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button type="button" onClick={() => setIsProjectModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition">
                  Cancel
                </button>
                <button type="submit" disabled={savingProject}
                  className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-sm transition flex items-center gap-1.5 disabled:opacity-50">
                  {savingProject && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {savingProject ? 'Saving...' : editingProject ? 'Save Changes' : 'Create Project'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════
          MODAL: PROJECT DETAIL (contacts list)
      ═══════════════════════════════════════════════ */}
      {openProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col">
            <div className={`p-4 border-b flex items-center justify-between ${
              COLOR_MAP[openProject.color].border
            } ${COLOR_MAP[openProject.color].bg}`}>
              <div className="flex items-center gap-2 min-w-0">
                <div className={`p-1.5 rounded-lg bg-black/40 ${COLOR_MAP[openProject.color].text}`}>
                  <FolderKanban className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-bold text-sm text-white truncate">{openProject.name}</h3>
                  <p className="text-[10px] text-slate-300">
                    {openProject.contacts.length} contacts
                    {openProject.description && ` · ${openProject.description}`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => openEditProject(openProject)}
                  className="px-2.5 py-1.5 rounded-lg bg-black/30 hover:bg-black/50 text-slate-200 text-xs font-semibold flex items-center gap-1 transition"
                  title="Edit project"
                >
                  <Edit2 className="w-3.5 h-3.5" /> Edit
                </button>
                <button
                  onClick={() => setDeletingProjectId(openProject.id)}
                  className="px-2.5 py-1.5 rounded-lg bg-black/30 hover:bg-rose-600 text-slate-200 hover:text-white text-xs font-semibold flex items-center gap-1 transition"
                  title="Delete project"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
                <button onClick={() => setOpenProjectDetailId(null)} className="text-slate-400 hover:text-white p-1 rounded-lg">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-4 overflow-y-auto flex-1 space-y-3">
              <input
                ref={excelInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleExcelFileSelected}
                className="hidden"
              />
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button onClick={openAddContact}
                    className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition">
                    <Plus className="w-3.5 h-3.5" /> Add Contact
                  </button>
                  <button onClick={() => excelInputRef.current?.click()}
                    className="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 transition"
                    title="Import names & phones from Excel (.xlsx, .xls, .csv)">
                    <Upload className="w-3.5 h-3.5" /> Import Excel
                  </button>
                  <button onClick={handleDownloadExcelTemplate}
                    className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium flex items-center gap-1 transition"
                    title="Download sample Excel template">
                    <Download className="w-3.5 h-3.5" /> Template
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <button onClick={handleExportCSV}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition"
                    title="Export as CSV">
                    <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
                  </button>
                  <button onClick={handleExportPDF}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition"
                    title="Export as PDF">
                    <FileDown className="w-3.5 h-3.5" /> PDF
                  </button>
                </div>
              </div>

              {openProject.contacts.length === 0 ? (
                <div className="py-10 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
                  <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <div className="text-xs">No contacts yet. Click "Add Contact" or "Import Excel".</div>
                </div>
              ) : (
                <div className="border border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-950 text-slate-400 text-[10px] uppercase tracking-wider">
                      <tr>
                        <th className="p-2.5">Name</th>
                        <th className="p-2.5">Phone</th>
                        <th className="p-2.5">Notes</th>
                        <th className="p-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {openProject.contacts.map(c => (
                        <tr key={c.id} className="hover:bg-slate-850/40">
                          <td className="p-2.5 font-semibold text-white">{c.name}</td>
                          <td className="p-2.5 font-mono text-slate-300">{formatPhoneDisplay(c.phone)}</td>
                          <td className="p-2.5 text-slate-500 truncate max-w-[200px]">{c.notes || '—'}</td>
                          <td className="p-2.5 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <button onClick={() => openEditContact(c)}
                                className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white">
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button onClick={() => setDeletingContactId(c.id)}
                                className="p-1.5 rounded hover:bg-rose-900/40 text-slate-400 hover:text-rose-400">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Inline contact form */}
              {contactFormOpen && (
                <form onSubmit={handleSaveContact} className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="text-xs font-semibold text-white">
                    {editingContactId ? 'Edit contact' : 'New contact'}
                  </div>
                  <input type="text" required placeholder="Name *" value={formContactName} onChange={e => setFormContactName(e.target.value)}
                    className="w-full bg-slate-900 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500" />
                  <input type="tel" required placeholder="Phone (0712345678 or 255712345678)" value={formContactPhone} onChange={e => setFormContactPhone(e.target.value)}
                    className="w-full bg-slate-900 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500 font-mono" />
                  <input type="text" placeholder="Notes (optional)" value={formContactNotes} onChange={e => setFormContactNotes(e.target.value)}
                    className="w-full bg-slate-900 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500" />
                  <div className="flex items-center justify-end gap-2">
                    <button type="button" onClick={resetContactForm}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                      Cancel
                    </button>
                    <button type="submit" disabled={savingContact}
                      className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50">
                      {savingContact && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {savingContact ? 'Saving...' : editingContactId ? 'Update' : 'Add'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════
          MODAL: TEMPLATE CREATE / EDIT
      ═══════════════════════════════════════════════ */}
      {isTemplateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="p-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-bold text-sm text-white flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-violet-400" />
                {editingTemplate ? 'Edit Message' : 'New Message'}
              </h3>
              <button onClick={() => setIsTemplateModalOpen(false)} className="text-slate-400 hover:text-white p-1 rounded">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveTemplate} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Title *</label>
                <input type="text" required value={formTemplateTitle} onChange={e => setFormTemplateTitle(e.target.value)}
                  placeholder="Mfano: Kumbusho la Mkutano"
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-violet-500" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Sender *</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {BEEM_SENDERS.map(s => (
                    <button key={s} type="button" onClick={() => setFormTemplateSender(s)}
                      className={`py-2 px-1 rounded-lg border text-[10px] font-semibold text-center transition ${
                        formTemplateSender === s
                          ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                      }`}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center justify-between">
                  <span>Body *</span>
                  <span className="text-[10px] text-slate-500">Use <code className="bg-slate-800 px-1 rounded">{'{name}'}</code></span>
                </label>
                <textarea rows={6} required value={formTemplateBody} onChange={e => setFormTemplateBody(e.target.value)}
                  placeholder={`Habari {name}, tunakukumbusha...`}
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-violet-500 resize-none font-mono" />
              </div>
              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button type="button" onClick={() => setIsTemplateModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition">
                  Cancel
                </button>
                <button type="submit"
                  className="px-5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold shadow-sm transition">
                  {editingTemplate ? 'Save Changes' : 'Create'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm delete: project */}
      {deletingProjectId && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="p-5">
              <div className="flex items-center gap-2 mb-3 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-bold text-sm text-white">Delete project?</h3>
              </div>
              <p className="text-xs text-slate-300 mb-4">All contacts inside this project will be removed. This cannot be undone.</p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setDeletingProjectId(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                  Cancel
                </button>
                <button onClick={handleDeleteProject}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm delete: contact */}
      {deletingContactId && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="p-5">
              <div className="flex items-center gap-2 mb-3 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-bold text-sm text-white">Remove contact?</h3>
              </div>
              <div className="flex justify-end gap-2">
                <button onClick={() => setDeletingContactId(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                  Cancel
                </button>
                <button onClick={handleDeleteContact}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">
                  Remove
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm delete: template */}
      {deletingTemplateId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="p-5">
              <div className="flex items-center gap-2 mb-3 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-bold text-sm text-white">Delete message template?</h3>
              </div>
              <div className="flex justify-end gap-2">
                <button onClick={() => setDeletingTemplateId(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                  Cancel
                </button>
                <button onClick={handleDeleteTemplate}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Edit Scheduled Message */}
      {editingScheduled && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="p-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-bold text-sm text-white flex items-center gap-2">
                <Calendar className="w-4 h-4 text-emerald-400" />
                Edit Scheduled Message
              </h3>
              <button onClick={() => setEditingScheduled(null)} className="text-slate-400 hover:text-white p-1 rounded">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEditedScheduled} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Project *</label>
                <select
                  required
                  value={formEditSchedProjectId}
                  onChange={e => setFormEditSchedProjectId(e.target.value)}
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                >
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>{p.name} ({p.contacts.length} contacts)</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Sender *</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {BEEM_SENDERS.map(s => (
                    <button key={s} type="button" onClick={() => setFormEditSchedSender(s)}
                      className={`py-2 px-1 rounded-lg border text-[10px] font-semibold text-center transition ${
                        formEditSchedSender === s
                          ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                      }`}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Schedule at *</label>
                <input
                  type="datetime-local"
                  required
                  value={formEditSchedAt}
                  onChange={e => setFormEditSchedAt(e.target.value)}
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center justify-between">
                  <span>Message body *</span>
                  <span className="text-[10px] text-slate-500">Use <code className="bg-slate-800 px-1 rounded">{'{name}'}</code></span>
                </label>
                <textarea
                  rows={5}
                  required
                  value={formEditSchedBody}
                  onChange={e => setFormEditSchedBody(e.target.value)}
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500 resize-none font-mono"
                />
              </div>
              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button type="button" onClick={() => setEditingScheduled(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition">
                  Cancel
                </button>
                <button type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm transition">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm delete: scheduled message */}
      {deletingScheduledId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="p-5">
              <div className="flex items-center gap-2 mb-3 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="font-bold text-sm text-white">Delete scheduled message?</h3>
              </div>
              <p className="text-xs text-slate-300 mb-4">This scheduled message will be permanently removed.</p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setDeletingScheduledId(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">
                  Cancel
                </button>
                <button onClick={handleDeleteScheduled}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Excel Import Preview */}
      {isImportModalOpen && openProject && (() => {
        const readyCount = importRows.filter(r => r.status === 'READY').length;
        const dupCount = importRows.filter(r => r.status === 'DUPLICATE').length;
        const invalidCount = importRows.filter(r => r.status === 'INVALID').length;

        return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs">
            <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
              <div className="p-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="p-1.5 rounded-lg bg-blue-500/15 text-blue-400 border border-blue-500/30">
                    <FileSpreadsheet className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-bold text-sm text-white truncate">Import Contacts from Excel</h3>
                    <p className="text-[11px] text-slate-400 truncate">
                      {importFileName} → <span className="text-slate-200 font-medium">{openProject.name}</span>
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setIsImportModalOpen(false)}
                  className="text-slate-400 hover:text-white p-1 rounded"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 space-y-3 flex-1 overflow-y-auto">
                {/* Summary Strip */}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25">
                    <div className="text-[10px] uppercase font-semibold text-emerald-300">Ready to Import</div>
                    <div className="text-lg font-bold font-mono text-emerald-400">{readyCount}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25">
                    <div className="text-[10px] uppercase font-semibold text-amber-300">Duplicates Skipped</div>
                    <div className="text-lg font-bold font-mono text-amber-400">{dupCount}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25">
                    <div className="text-[10px] uppercase font-semibold text-rose-300">Invalid Rows</div>
                    <div className="text-lg font-bold font-mono text-rose-400">{invalidCount}</div>
                  </div>
                </div>

                {/* Preview Table */}
                <div className="border border-slate-800 rounded-xl overflow-hidden">
                  <div className="max-h-72 overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-950 text-slate-400 text-[10px] uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="p-2.5">Row</th>
                          <th className="p-2.5">Name</th>
                          <th className="p-2.5">Phone</th>
                          <th className="p-2.5">Notes</th>
                          <th className="p-2.5 text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {importRows.map((row, idx) => (
                          <tr key={`${row.rowNum}-${idx}`} className={row.status === 'READY' ? '' : 'opacity-65 bg-slate-950/40'}>
                            <td className="p-2.5 font-mono text-slate-500">{row.rowNum}</td>
                            <td className="p-2.5 font-semibold text-white">{row.name}</td>
                            <td className="p-2.5 font-mono text-slate-300">
                              {row.status === 'READY' ? formatPhoneDisplay(row.normalizedPhone) : row.phone || '—'}
                            </td>
                            <td className="p-2.5 text-slate-400 truncate max-w-[140px]">{row.notes || '—'}</td>
                            <td className="p-2.5 text-right whitespace-nowrap">
                              {row.status === 'READY' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold">
                                  <CheckCircle2 className="w-3 h-3" /> Ready
                                </span>
                              )}
                              {row.status === 'DUPLICATE' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-semibold">
                                  {row.reason}
                                </span>
                              )}
                              {row.status === 'INVALID' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[10px] font-semibold">
                                  {row.reason}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div className="p-4 border-t border-slate-800 bg-slate-950/50 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleDownloadExcelTemplate}
                  className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1 font-medium"
                >
                  <Download className="w-3.5 h-3.5" /> Download Sample Excel
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsImportModalOpen(false)}
                    className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={readyCount === 0 || isImportingContacts}
                    onClick={handleConfirmExcelImport}
                    className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold shadow-sm transition flex items-center gap-1.5"
                  >
                    {isImportingContacts ? (
                      <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Importing...</>
                    ) : (
                      <><Upload className="w-3.5 h-3.5" /> Import {readyCount} Contacts</>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default Projects;
