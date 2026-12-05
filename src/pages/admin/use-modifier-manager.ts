import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useClientSessionScope } from '@/lib/client-session';
import { apiFetch } from './menu-api';
import { EMPTY_MODIFIER_CHOICE, EMPTY_MODIFIER_GROUP } from './types';
import type {
  ModifierChoice,
  ModifierGroup,
  ModifierChoiceFormData,
  ModifierGroupFormData,
} from './types';

/**
 * Modifier management for the menu admin page.
 *
 * Consumes the existing `/api/menu-modifiers` CRUD API rather than touching D1
 * directly, so staff authorization stays in one place and the admin surface
 * matches the contract the order pipeline already validates against.
 */

const GROUPS_KEY = ['admin-modifier-groups'];

export function useModifierManager() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const session = useClientSessionScope();
  const groupsKey = [...GROUPS_KEY, session.tenantId, session.userScope] as const;

  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ModifierGroup | null>(null);
  const [groupForm, setGroupForm] = useState<ModifierGroupFormData>(EMPTY_MODIFIER_GROUP);

  const [choiceGroupId, setChoiceGroupId] = useState<string | null>(null);
  const [choiceForm, setChoiceForm] = useState<ModifierChoiceFormData>(EMPTY_MODIFIER_CHOICE);
  /** Non-null when the modal is editing an existing choice rather than creating one. */
  const [editingChoice, setEditingChoice] = useState<ModifierChoice | null>(null);

  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<ModifierGroup | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setGroupModalOpen(false);
    setEditingGroup(null);
    setGroupForm(EMPTY_MODIFIER_GROUP);
    setChoiceGroupId(null);
    setChoiceForm(EMPTY_MODIFIER_CHOICE);
    setEditingChoice(null);
    setConfirmDeleteGroup(null);
    setErrors({});
    setActionError(null);
  }, [session.tenantId, session.userScope]);

  const groupsQuery = useQuery<{ success: boolean; data: ModifierGroup[] }>({
    queryKey: groupsKey,
    queryFn: () => apiFetch('/api/menu-modifiers/groups'),
  });

  /** Choices are per-group, so they key off the group id being inspected. */
  const choicesQuery = useQuery<{ success: boolean; data: ModifierChoice[] }>({
    queryKey: ['admin-modifier-choices', session.tenantId, session.userScope, choiceGroupId],
    queryFn: () => apiFetch(`/api/menu-modifiers/groups/${choiceGroupId}/choices`),
    enabled: choiceGroupId !== null,
  });

  function invalidateAll() {
    queryClient.invalidateQueries({ queryKey: groupsKey });
    queryClient.invalidateQueries({ queryKey: ['admin-modifier-choices', session.tenantId, session.userScope] });
    queryClient.invalidateQueries({ queryKey: ['admin-product-groups', session.tenantId, session.userScope] });
    queryClient.invalidateQueries({ queryKey: ['menu'] });
  }

  const createGroupMutation = useMutation({
    mutationFn: (formData: ModifierGroupFormData) =>
      apiFetch('/api/menu-modifiers/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: formData.name,
          type: formData.type,
          required: formData.required,
          sort_order: Number(formData.sort_order),
        }),
        headers: { 'If-Match': '*' },
      }),
    onSuccess: () => {
      invalidateAll();
      closeGroupModal();
    },
    onError: (err: Error) => setErrors({ _form: err.message }),
  });

  const deleteGroupMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/menu-modifiers/groups/${id}`, { method: 'DELETE', headers: { 'If-Match': '*' } }),
    onSuccess: () => {
      setActionError(null);
      invalidateAll();
      setConfirmDeleteGroup(null);
    },
    onError: (err: Error) => {
      setConfirmDeleteGroup(null);
      setErrors({ _form: err.message });
      setActionError(err.message || 'Không thể xoá nhóm tùy chọn');
    },
  });

  const createChoiceMutation = useMutation({
    mutationFn: (vars: { groupId: string; formData: ModifierChoiceFormData }) =>
      apiFetch(`/api/menu-modifiers/groups/${vars.groupId}/choices`, {
        method: 'POST',
        body: JSON.stringify({
          name: vars.formData.name,
          price_delta: Number(vars.formData.price_delta),
          sort_order: 0,
        }),
        headers: { 'If-Match': '*' },
      }),
    onSuccess: () => {
      invalidateAll();
      closeChoiceModal();
    },
    onError: (err: Error) => setErrors({ _form: err.message }),
  });

  const updateChoiceMutation = useMutation({
    mutationFn: (vars: { groupId: string; choiceId: string; formData: ModifierChoiceFormData }) =>
      apiFetch(`/api/menu-modifiers/groups/${vars.groupId}/choices/${vars.choiceId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: vars.formData.name,
          price_delta: Number(vars.formData.price_delta),
        }),
        headers: { 'If-Match': '*' },
      }),
    onSuccess: () => {
      invalidateAll();
      closeChoiceModal();
    },
    onError: (err: Error) => setErrors({ _form: err.message }),
  });

  const deleteChoiceMutation = useMutation({
    mutationFn: (vars: { groupId: string; choiceId: string }) =>
      apiFetch(`/api/menu-modifiers/groups/${vars.groupId}/choices/${vars.choiceId}`, {
        method: 'DELETE',
        headers: { 'If-Match': '*' },
      }),
    onSuccess: () => {
      invalidateAll();
      closeChoiceModal();
    },
    onError: (err: Error) => setErrors({ _form: err.message }),
  });

  // Product↔group linking lives outside this hook — that surface is anchored on
  // a product rather than a group, so it carries its own queries and mutation
  // pair. Exposing them here would leave two owners for the same endpoint.

  function openAddGroupModal() {
    setEditingGroup(null);
    setGroupForm(EMPTY_MODIFIER_GROUP);
    setErrors({});
    setGroupModalOpen(true);
  }

  function closeGroupModal() {
    setGroupModalOpen(false);
    setEditingGroup(null);
    setGroupForm(EMPTY_MODIFIER_GROUP);
    setErrors({});
  }

  function openChoiceModal(group: ModifierGroup) {
    setChoiceGroupId(group.id);
    setEditingChoice(null);
    setChoiceForm(EMPTY_MODIFIER_CHOICE);
    setErrors({});
  }

  function openEditChoiceModal(group: ModifierGroup, choice: ModifierChoice) {
    setChoiceGroupId(group.id);
    setEditingChoice(choice);
    setChoiceForm({ name: choice.name, price_delta: String(choice.price_delta) });
    setErrors({});
  }

  function closeChoiceModal() {
    setChoiceGroupId(null);
    setEditingChoice(null);
    setChoiceForm(EMPTY_MODIFIER_CHOICE);
    setErrors({});
  }

  /** Creates or updates depending on whether a choice is being edited. */
  function saveChoice() {
    if (!choiceGroupId) return;
    if (editingChoice) {
      updateChoiceMutation.mutate({ groupId: choiceGroupId, choiceId: editingChoice.id, formData: choiceForm });
      return;
    }
    createChoiceMutation.mutate({ groupId: choiceGroupId, formData: choiceForm });
  }

  /** Both choice paths drive the same button, so the spinner tracks either. */
  const savingChoice = createChoiceMutation.isPending || updateChoiceMutation.isPending;

  function handleGroupFormChange(field: keyof ModifierGroupFormData, value: string | boolean) {
    setGroupForm((prev) => ({ ...prev, [field]: value }) as ModifierGroupFormData);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[field];
      delete next._form;
      return next;
    });
  }

  function handleChoiceFormChange(field: keyof ModifierChoiceFormData, value: string) {
    setChoiceForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => {
      const next = { ...prev };
      delete next[field];
      delete next._form;
      return next;
    });
  }

  /** Deltas must be integer VND — the server rejects anything else outright. */
  function validateGroupForm(): boolean {
    const errs: Record<string, string> = {};
    if (!groupForm.name.trim()) errs.name = t('adminMenu.nameRequired');
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  function validateChoiceForm(): boolean {
    const errs: Record<string, string> = {};
    if (!choiceForm.name.trim()) errs.name = t('adminMenu.nameRequired');
    if (!Number.isInteger(Number(choiceForm.price_delta))) {
      errs.price_delta = t('adminMenu.integerVnd');
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  return {
    t,
    groupsQuery,
    choicesQuery,
    groupModalOpen,
    editingGroup,
    groupForm,
    choiceGroupId,
    choiceForm,
    editingChoice,
    savingChoice,
    confirmDeleteGroup,
    setConfirmDeleteGroup,
    errors,
    actionError,
    clearActionError: () => setActionError(null),
    createGroupMutation,
    deleteGroupMutation,
    createChoiceMutation,
    updateChoiceMutation,
    deleteChoiceMutation,
    openAddGroupModal,
    closeGroupModal,
    openChoiceModal,
    openEditChoiceModal,
    closeChoiceModal,
    saveChoice,
    handleGroupFormChange,
    handleChoiceFormChange,
    validateGroupForm,
    validateChoiceForm,
  };
}
