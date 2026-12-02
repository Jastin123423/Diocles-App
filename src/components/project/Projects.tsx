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
} from '../../types';
import { formatDateTime } from '../../utils/formatters';
import { CloudflareApi } from '../../services/cloudflareApi';
import { sendBulkSms } from '../../services/beemService';
import { downloadProjectContactsPdf } from '../../services/pdfService';
import {
  FolderKanban, Plus, Search, X, Users, Edit2, Trash2, Download,
  MessageSquare, Send, CheckCircle2, AlertTriangle, Loader2, RefreshCw,
  FileDown, FileSpreadsheet, Upload, Palette, Phone, Check, Info,
} from 'lucide-react';

const PROJECTS_STORAGE_KEY = 'diocres_projects_v1';
const UNSYNCED_PROJECTS_KEY = 'diocres_unsynced_projects_v1';
const SYNCED_PROJECTS_KEY = 'diocres_synced_projects_v1';

const loadLocalJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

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

interface SendResult {
  total: number;
  sent: number;
  failed: number;
  failedContacts: Array<{ name: string; phone: string; error?: string }>;
  sender: string;
}

export const Projects: React.FC = () => {
  const { currentUser, dbState, addToast, logout } = useApp();

  // Persisted data (synced with /api/projects)
  const [projects, setProjects] = useState<Project[]>(() => loadLocalJson<Project[]>(PROJECTS_STORAGE_KEY, []));
  const [unsyncedProjectIds, setUnsyncedProjectIds] = useState<string[]>(() =>
    loadLocalJson<string[]>(UNSYNCED_PROJECTS_KEY, [])
  );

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

        const localOnly = currentLocal.filter(
          p => !cloudIds.has(p.id) && (currentUnsynced.has(p.id) || !previouslySyncedIds.has(p.id))
        );

        const nextUnsyncedIds = localOnly.map(p => p.id);
        setUnsyncedProjectIds(nextUnsyncedIds);
        recordSyncedIds(cloudProjects.map(p => p.id));
        setProjects([...localOnly, ...cloudProjects]);

        if (localOnly.length > 0) {
          let pushed = 0;
          for (const lp of localOnly) {
            try {
              await pushLocalProjectToDb(lp);
              pushed++;
            } catch { /* keep marked unsynced */ }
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

  useEffect(() => {
    try { localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects)); } catch { /* ignore */ }
  }, [projects]);

  useEffect(() => {
    try { localStorage.setItem(UNSYNCED_PROJECTS_KEY, JSON.stringify(unsyncedProjectIds)); } catch { /* ignore */ }
  }, [unsyncedProjectIds]);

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

  // Excel import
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

  // Delete confirmations
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [deletingContactId, setDeletingContactId] = useState<string | null>(null);

  // ✅ SEND MODAL STATE
  const [sendingProjectId, setSendingProjectId] = useState<string | null>(null);
  const [sendSender, setSendSender] = useState<BeemSender>(BEEM_SENDERS[0]);
  const [sendBody, setSendBody] = useState('');
  const [isSendingNow, setIsSendingNow] = useState(false);
  const [lastSendResult, setLastSendResult] = useState<SendResult | null>(null);

  const openProject = useMemo(
    () => projects.find(p => p.id === openProjectDetailId) || null,
    [projects, openProjectDetailId]
  );

  const sendProject = useMemo(
    () => projects.find(p => p.id === sendingProjectId) || null,
    [projects, sendingProjectId]
  );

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

  // ─── Project CRUD ────────────────────────────────────────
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
            name, description, color: formProjectColor,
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

  // ─── Contact CRUD ────────────────────────────────────────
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
      if (unsyncedProjectIds.includes(projectId)) {
        try {
          const syncedProj = await pushLocalProjectToDb(openProject);
          projectId = syncedProj.id;
        } catch { /* handled below */ }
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

  // ─── Excel import ────────────────────────────────────────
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
        addToast({ type: 'error', title: 'Faili tupu', description: 'Hakuna karatasi ndani ya faili.' });
        return;
      }

      const sheet = workbook.Sheets[firstSheetName];
      const matrix = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' })
        .filter(row => Array.isArray(row) && row.some(cell => cellToString(cell) !== ''));

      if (matrix.length === 0) {
        addToast({ type: 'error', title: 'Hakuna data', description: 'Faili haina majina wala namba.' });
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
          parsed.push({ rowNum: i + 1, name: '(No name)', phone: rawPhone, normalizedPhone: normPhone, notes: rawNotes || undefined, status: 'INVALID', reason: 'Missing name' });
          continue;
        }
        if (!validatePhone(rawPhone)) {
          parsed.push({ rowNum: i + 1, name: rawName, phone: rawPhone, normalizedPhone: normPhone, notes: rawNotes || undefined, status: 'INVALID', reason: 'Invalid phone' });
          continue;
        }
        if (existingPhones.has(normPhone)) {
          parsed.push({ rowNum: i + 1, name: rawName, phone: rawPhone, normalizedPhone: normPhone, notes: rawNotes || undefined, status: 'DUPLICATE', reason: 'Already in project' });
          continue;
        }
        if (seenInFile.has(normPhone)) {
          parsed.push({ rowNum: i + 1, name: rawName, phone: rawPhone, normalizedPhone: normPhone, notes: rawNotes || undefined, status: 'DUPLICATE', reason: 'Duplicate in file' });
          continue;
        }

        seenInFile.add(normPhone);
        parsed.push({ rowNum: i + 1, name: rawName, phone: rawPhone, normalizedPhone: normPhone, notes: rawNotes || undefined, status: 'READY' });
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
      if (unsyncedProjectIds.includes(projectId)) {
        try {
          const syncedProj = await pushLocalProjectToDb(openProject);
          projectId = syncedProj.id;
        } catch { /* handled below */ }
      }

      const addedContacts: ProjectContact[] = [];
      let dbSavedCount = 0;
      let dbFailedCount = 0;
      let firstErr = '';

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
                contact: { id: localId, name: r.name, phone, notes: r.notes, createdAt: ts } as ProjectContact,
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

  // ─── Export ──────────────────────────────────────────────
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
      if (res.success) addToast({ type: 'success', title: 'PDF imepakuliwa' });
      else addToast({ type: 'error', title: 'Imeshindikana kutengeneza PDF', description: res.error });
    } catch (err: any) {
      addToast({ type: 'error', title: 'Hitilafu ya PDF', description: err?.message || 'Imeshindikana.' });
    }
  };

  // ─── SEND NOW ────────────────────────────────────────────
  const openSendModal = (p: Project) => {
    setSendingProjectId(p.id);
    setSendSender(BEEM_SENDERS[0]);
    setSendBody('');
    setLastSendResult(null);
  };

  const handleSendNow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sendProject || isSendingNow) return;
    if (sendProject.contacts.length === 0) {
      addToast({ type: 'error', title: 'Project haina contacts', description: 'Ongeza watu kwanza.' });
      return;
    }
    if (!sendBody.trim()) {
      addToast({ type: 'error', title: 'Andika ujumbe' });
      return;
    }
    if (sendBody.length > 1000) {
      addToast({ type: 'error', title: 'Ujumbe ni mrefu mno', description: 'Kikomo ni herufi 1000.' });
      return;
    }

    setIsSendingNow(true);
    setLastSendResult(null);

    try {
      const res = await sendBulkSms({
        projectId: sendProject.id,
        sender: sendSender,
        body: sendBody.trim(),
      });

      if (res.success && res.stats) {
        const failed = (res.results || []).filter(r => !r.success);
        const result: SendResult = {
          total: res.stats.total,
          sent: res.stats.sent,
          failed: res.stats.failed,
          sender: sendSender,
          failedContacts: failed.map(f => ({ name: f.name, phone: f.phone, error: f.error })),
        };
        setLastSendResult(result);

        if (res.stats.failed === 0) {
          addToast({
            type: 'success',
            title: `✅ Ujumbe umetumwa kwa wote!`,
            description: `${res.stats.sent}/${res.stats.total} wamepokea kupitia ${sendSender}.`,
          });
        } else if (res.stats.sent === 0) {
          addToast({
            type: 'error',
            title: 'Ujumbe haujatumwa',
            description: `Wote ${res.stats.failed} wameshindwa. Angalia matokeo hapa chini.`,
          });
        } else {
          addToast({
            type: 'info',
            title: 'Ujumbe umetumwa kwa baadhi',
            description: `${res.stats.sent} wamepokea, ${res.stats.failed} wameshindwa.`,
          });
        }
      } else {
        addToast({
          type: 'error',
          title: 'Imeshindikana kutuma',
          description: res.error || 'Hitilafu ya seva.',
        });
        setLastSendResult({
          total: sendProject.contacts.length,
          sent: 0,
          failed: sendProject.contacts.length,
          sender: sendSender,
          failedContacts: [],
        });
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Hitilafu ya mtandao',
        description: err?.message || 'Imeshindikana kuwasiliana na seva.',
      });
    } finally {
      setIsSendingNow(false);
    }
  };

  const closeSendModal = () => {
    setSendingProjectId(null);
    setSendBody('');
    setLastSendResult(null);
  };

  // Access guard
  if (!currentUser || (currentUser.role !== 'ADMIN' && !currentUser.permissions?.canManageProjects)) {
    return null;
  }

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
            <p className="text-xs text-slate-400">Manage projects, contacts, and send SMS broadcasts</p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {unsyncedProjectIds.length > 0 && (
            <button
              onClick={handleSyncAllUnsynced}
              disabled={syncingUnsynced}
              className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition disabled:opacity-50"
              title="Push local unsynced projects to Cloudflare D1"
            >
              {syncingUnsynced ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              Sync {unsyncedProjectIds.length} to DB
            </button>
          )}
          <button
            onClick={() => fetchProjectsFromCloud(true)}
            disabled={loadingData}
            className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50"
            title="Refresh from database"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={openCreateProject}
            className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition">
            <Plus className="w-4 h-4" /> New Project
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {authSyncNeeded && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-amber-300">Database sign-in required</div>
                <div className="text-[11px] text-amber-200/80 mt-0.5">
                  Sign out and sign in again so projects, contacts, and SMS sends sync with the database.
                </div>
              </div>
            </div>
            <button onClick={logout}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold transition shrink-0">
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
            <button onClick={() => fetchProjectsFromCloud(true)}
              className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold transition">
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
              const canSend = p.contacts.length > 0;
              return (
                <div
                  key={p.id}
                  className={`group relative bg-slate-900 border ${c.border} rounded-2xl p-4 hover:bg-slate-900/70 transition`}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div
                      className="flex items-center gap-2 cursor-pointer flex-1 min-w-0"
                      onClick={() => setOpenProjectDetailId(p.id)}
                    >
                      <div className={`p-2 rounded-lg ${c.bg} ${c.text} border ${c.border} shrink-0`}>
                        <FolderKanban className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-bold text-sm text-white truncate">{p.name}</h3>
                        {isUnsynced && (
                          <span className="inline-block mt-0.5 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[9px] font-semibold">
                            Local only
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      onClick={(e) => { e.stopPropagation(); openSendModal(p); }}
                      disabled={!canSend}
                      className={`px-2.5 py-1.5 rounded-lg text-white text-[11px] font-bold flex items-center gap-1 shrink-0 transition ${
                        canSend
                          ? 'bg-emerald-600 hover:bg-emerald-500 shadow-sm'
                          : 'bg-slate-700 opacity-50 cursor-not-allowed'
                      }`}
                      title={canSend ? `Send SMS to ${p.contacts.length} contacts` : 'Add contacts first'}
                    >
                      <Send className="w-3.5 h-3.5" /> Send
                    </button>
                  </div>

                  {p.description && <p className="text-[11px] text-slate-500 mt-0.5 truncate">{p.description}</p>}

                  <div className="flex items-center gap-2 mt-3 pt-3 border-t border-slate-800">
                    <div className="flex items-center gap-1 text-xs text-slate-400">
                      <Users className={`w-3.5 h-3.5 ${c.text}`} />
                      <span className="font-mono font-semibold text-slate-200">{p.contacts.length}</span>
                      <span className="text-slate-500">contacts</span>
                    </div>
                    <div className="flex-1" />
                    <div className="flex items-center gap-1">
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
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* MODAL: Project Create / Edit */}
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

      {/* MODAL: Project Detail (contacts) */}
      {openProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col">
            <div className={`p-4 border-b flex items-center justify-between ${COLOR_MAP[openProject.color].border} ${COLOR_MAP[openProject.color].bg}`}>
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
                  onClick={() => { setOpenProjectDetailId(null); openSendModal(openProject); }}
                  disabled={openProject.contacts.length === 0}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 transition disabled:opacity-50"
                  title="Send SMS to all contacts"
                >
                  <Send className="w-3.5 h-3.5" /> Send
                </button>
                <button
                  onClick={() => openEditProject(openProject)}
                  className="px-2.5 py-1.5 rounded-lg bg-black/30 hover:bg-black/50 text-slate-200 text-xs font-semibold flex items-center gap-1 transition"
                  title="Edit project"
                >
                  <Edit2 className="w-3.5 h-3.5" /> Edit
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
                    title="Import from Excel (.xlsx, .xls, .csv)">
                    <Upload className="w-3.5 h-3.5" /> Import Excel
                  </button>
                  <button onClick={handleDownloadExcelTemplate}
                    className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium flex items-center gap-1 transition"
                    title="Download sample template">
                    <Download className="w-3.5 h-3.5" /> Template
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <button onClick={handleExportCSV}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition"
                    title="Export CSV">
                    <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
                  </button>
                  <button onClick={handleExportPDF}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition"
                    title="Export PDF">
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

      {/* ✅ MODAL: Send SMS */}
      {sendProject && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden">
            <div className="p-4 bg-gradient-to-r from-emerald-950/60 to-slate-900 border-b border-emerald-800/40 flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <div className="p-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
                  <Send className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-bold text-sm text-white truncate">Send SMS Broadcast</h3>
                  <p className="text-[10px] text-slate-300 truncate">
                    → {sendProject.name} · {sendProject.contacts.length} contacts
                  </p>
                </div>
              </div>
              <button onClick={closeSendModal} className="text-slate-400 hover:text-white p-1 rounded-lg shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSendNow} className="p-4 space-y-3 flex-1 overflow-y-auto">
              {!lastSendResult && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Sender name *</label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {BEEM_SENDERS.map(s => (
                        <button key={s} type="button" onClick={() => setSendSender(s)}
                          className={`py-2 px-1 rounded-lg border text-[10px] font-semibold text-center transition ${
                            sendSender === s
                              ? 'bg-emerald-600/20 border-emerald-500 text-emerald-200'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                          }`}>
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center justify-between">
                      <span>Message body *</span>
                      <span className="text-[10px] text-slate-500">
                        Use <code className="bg-slate-800 px-1 rounded">{'{name}'}</code> for each recipient's first name
                      </span>
                    </label>
                    <textarea
                      rows={6}
                      value={sendBody}
                      onChange={e => setSendBody(e.target.value)}
                      placeholder={`Habari {name}, tunakukumbusha mkutano wetu kesho saa 10 asubuhi...`}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500 resize-none font-mono"
                    />
                    <div className="flex items-center justify-between mt-1 text-[10px]">
                      <span className="text-slate-500">
                        {sendBody.length} / 1000 chars
                      </span>
                      <span className="text-slate-500">
                        {sendProject.contacts.length} recipients
                      </span>
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-start gap-2">
                    <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                    <div className="text-[11px] text-slate-400">
                      Ujumbe utatumwa mara moja kwa wateja wote wa project hii kupitia Beem. Kila mteja atapokea ujumbe wake binafsi na jina lake (kama umetumia <code className="bg-slate-800 px-1 rounded text-slate-300">{'{name}'}</code>).
                    </div>
                  </div>
                </>
              )}

              {lastSendResult && (
                <div className="space-y-3">
                  <div className={`p-4 rounded-xl border-2 ${
                    lastSendResult.failed === 0
                      ? 'bg-emerald-950/40 border-emerald-600/50'
                      : lastSendResult.sent === 0
                      ? 'bg-rose-950/40 border-rose-600/50'
                      : 'bg-amber-950/40 border-amber-600/50'
                  }`}>
                    <div className="flex items-center gap-2 mb-2">
                      {lastSendResult.failed === 0 ? (
                        <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                      ) : (
                        <AlertTriangle className="w-5 h-5 text-amber-400" />
                      )}
                      <div className="font-bold text-sm text-white">
                        {lastSendResult.failed === 0
                          ? 'Imetumwa kwa wote! 🎉'
                          : lastSendResult.sent === 0
                          ? 'Haijafanikiwa'
                          : 'Imetumwa kwa baadhi'}
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="p-2 rounded bg-black/30">
                        <div className="text-[10px] text-slate-400 uppercase">Total</div>
                        <div className="text-lg font-bold font-mono text-white">{lastSendResult.total}</div>
                      </div>
                      <div className="p-2 rounded bg-black/30">
                        <div className="text-[10px] text-emerald-400 uppercase">Sent</div>
                        <div className="text-lg font-bold font-mono text-emerald-400">{lastSendResult.sent}</div>
                      </div>
                      <div className="p-2 rounded bg-black/30">
                        <div className="text-[10px] text-rose-400 uppercase">Failed</div>
                        <div className="text-lg font-bold font-mono text-rose-400">{lastSendResult.failed}</div>
                      </div>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-2 text-center">
                      Sender: <span className="font-mono text-slate-300">{lastSendResult.sender}</span>
                    </div>
                  </div>

                  {lastSendResult.failedContacts.length > 0 && (
                    <div className="border border-rose-500/30 rounded-xl overflow-hidden">
                      <div className="px-3 py-2 bg-rose-950/40 border-b border-rose-500/30 text-[11px] font-semibold text-rose-200 flex items-center gap-1.5">
                        <AlertTriangle className="w-3 h-3" /> Failed contacts ({lastSendResult.failedContacts.length})
                      </div>
                      <div className="max-h-40 overflow-y-auto divide-y divide-slate-800">
                        {lastSendResult.failedContacts.map((f, i) => (
                          <div key={i} className="p-2 flex items-center justify-between text-[11px]">
                            <div>
                              <div className="text-white font-semibold">{f.name}</div>
                              <div className="text-slate-500 font-mono text-[10px]">{formatPhoneDisplay(f.phone)}</div>
                            </div>
                            {f.error && <span className="text-rose-400 text-[10px] ml-2 shrink-0">{f.error}</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                {!lastSendResult ? (
                  <>
                    <button type="button" onClick={closeSendModal}
                      className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition">
                      Cancel
                    </button>
                    <button type="submit" disabled={isSendingNow || !sendBody.trim()}
                      className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md transition flex items-center gap-2 disabled:opacity-50">
                      {isSendingNow ? (
                        <><Loader2 className="w-4 h-4 animate-spin" /> Inatuma...</>
                      ) : (
                        <><Send className="w-4 h-4" /> Send Now ({sendProject.contacts.length})</>
                      )}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button"
                      onClick={() => { setLastSendResult(null); setSendBody(''); }}
                      className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition">
                      Send Another
                    </button>
                    <button type="button" onClick={closeSendModal}
                      className="px-5 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold transition">
                      Close
                    </button>
                  </>
                )}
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
              <p className="text-xs text-slate-300 mb-4">All contacts will be removed. This cannot be undone.</p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setDeletingProjectId(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">Cancel</button>
                <button onClick={handleDeleteProject}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">Delete</button>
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
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800">Cancel</button>
                <button onClick={handleDeleteContact}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold">Remove</button>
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
                <button onClick={() => setIsImportModalOpen(false)} className="text-slate-400 hover:text-white p-1 rounded">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 space-y-3 flex-1 overflow-y-auto">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25">
                    <div className="text-[10px] uppercase font-semibold text-emerald-300">Ready</div>
                    <div className="text-lg font-bold font-mono text-emerald-400">{readyCount}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25">
                    <div className="text-[10px] uppercase font-semibold text-amber-300">Duplicate</div>
                    <div className="text-lg font-bold font-mono text-amber-400">{dupCount}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25">
                    <div className="text-[10px] uppercase font-semibold text-rose-300">Invalid</div>
                    <div className="text-lg font-bold font-mono text-rose-400">{invalidCount}</div>
                  </div>
                </div>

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
                <button type="button" onClick={handleDownloadExcelTemplate}
                  className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1 font-medium">
                  <Download className="w-3.5 h-3.5" /> Download Sample
                </button>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setIsImportModalOpen(false)}
                    className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition">
                    Cancel
                  </button>
                  <button type="button" disabled={readyCount === 0 || isImportingContacts}
                    onClick={handleConfirmExcelImport}
                    className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold shadow-sm transition flex items-center gap-1.5">
                    {isImportingContacts ? (
                      <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Importing...</>
                    ) : (
                      <><Upload className="w-3.5 h-3.5" /> Import {readyCount}</>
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
