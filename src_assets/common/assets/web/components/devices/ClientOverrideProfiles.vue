<script setup lang="ts">
// Editor section for a client's named override profiles. It only reshapes the draft
// through the pure helpers; saving the device persists the result.
import { computed, nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import { AppButton, ConfirmDialog, SettingRow, StatusBadge } from '@/components/ui';
import {
  MAX_OVERRIDE_PROFILES,
  createProfile,
  deleteProfile,
  duplicateProfile,
  profileNameProblem,
  profileNames,
  renameProfile,
  selectProfile,
  type ProfileProblem,
  type ProfileResult,
  type ProfileState,
} from '@/utils/clientOverrideProfiles';

type NameMode = 'create' | 'duplicate' | 'rename';

const props = defineProps<{
  state: ProfileState;
  busy: boolean;
  controlIdPrefix: string;
}>();

const emit = defineEmits<{
  change: [state: ProfileState];
}>();

const { t } = useI18n();

const mode = ref<NameMode | null>(null);
const nameInput = ref('');
const submitProblem = ref<ProfileProblem | null>(null);
const deleteOpen = ref(false);
const announcement = ref('');
const selectElement = ref<HTMLSelectElement | null>(null);
const nameElement = ref<HTMLInputElement | null>(null);
let trigger: HTMLElement | null = null;

const selected = computed(() => props.state.activeOverrideProfile);
const names = computed(() => profileNames(props.state.overrideProfiles));
const atLimit = computed(() => names.value.length >= MAX_OVERRIDE_PROFILES);
const trimmedName = computed(() => nameInput.value.trim());
const nameProblem = computed<ProfileProblem | null>(() =>
  mode.value
    ? profileNameProblem(
        trimmedName.value,
        names.value,
        mode.value === 'rename' ? selected.value : '',
      )
    : null,
);
const visibleProblem = computed<ProfileProblem | null>(() => {
  const problem = submitProblem.value ?? nameProblem.value;
  return problem === 'empty' ? null : problem;
});

const nameId = computed(() => `${props.controlIdPrefix}-name`);
const selectId = computed(() => `${props.controlIdPrefix}-select`);
const errorId = computed(() => `${props.controlIdPrefix}-name-error`);

function problemText(problem: ProfileProblem): string {
  return t(`ui.devices.profiles.problem_${problem}`, {
    max: problem === 'limit' ? MAX_OVERRIDE_PROFILES : 64,
  });
}

function focusSelect(): void {
  void nextTick(() => selectElement.value?.focus());
}

function apply(result: ProfileResult, message: string): boolean {
  if (!result.ok) {
    submitProblem.value = result.problem;
    return false;
  }
  emit('change', result.state);
  announcement.value = message;
  return true;
}

function onSelect(event: Event): void {
  const select = event.target as HTMLSelectElement;
  const name = select.value;
  // The list reflects the draft; it moves when the parent applies the change.
  select.value = selected.value;
  apply(
    selectProfile(props.state, name),
    name
      ? t('ui.devices.profiles.announce_selected', { name })
      : t('ui.devices.profiles.announce_detached'),
  );
}

function openName(next: NameMode, event?: MouseEvent): void {
  trigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  mode.value = next;
  submitProblem.value = null;
  nameInput.value =
    next === 'rename'
      ? selected.value
      : next === 'duplicate'
        ? t('ui.devices.profiles.copy_name', { name: selected.value })
        : '';
  void nextTick(() => {
    nameElement.value?.focus();
    nameElement.value?.select();
  });
}

function closeName(): void {
  mode.value = null;
  submitProblem.value = null;
  const target = trigger;
  trigger = null;
  if (target?.isConnected && !(target as HTMLButtonElement).disabled) {
    void nextTick(() => target.focus());
  } else {
    focusSelect();
  }
}

function submitName(): void {
  const current = mode.value;
  if (!current || nameProblem.value) return;
  const name = trimmedName.value;
  const done =
    current === 'create'
      ? apply(createProfile(props.state, name), t('ui.devices.profiles.announce_created', { name }))
      : current === 'duplicate'
        ? apply(
            duplicateProfile(props.state, selected.value, name),
            t('ui.devices.profiles.announce_duplicated', { name }),
          )
        : apply(
            renameProfile(props.state, selected.value, name),
            t('ui.devices.profiles.announce_renamed', { name }),
          );
  if (!done) return;
  mode.value = null;
  trigger = null;
  focusSelect();
}

function confirmDelete(): void {
  const name = selected.value;
  if (
    apply(deleteProfile(props.state, name), t('ui.devices.profiles.announce_deleted', { name }))
  ) {
    focusSelect();
  }
}
</script>

<template>
  <section class="client-profiles" :aria-labelledby="`${controlIdPrefix}-title`">
    <div class="client-profiles__heading">
      <div>
        <h3 :id="`${controlIdPrefix}-title`">{{ t('ui.devices.profiles.title') }}</h3>
        <p>{{ t('ui.devices.profiles.description') }}</p>
      </div>
      <StatusBadge
        :label="
          selected
            ? t('ui.devices.profiles.active_badge', { name: selected })
            : t('ui.devices.profiles.active_none')
        "
        :tone="selected ? 'info' : 'neutral'"
        compact
      />
    </div>

    <div class="vs-settings-group">
      <SettingRow
        :label="t('ui.devices.profiles.editing_label')"
        :description="t('ui.devices.profiles.editing_description')"
        :control-id="selectId"
      >
        <select
          :id="selectId"
          ref="selectElement"
          class="vs-select"
          :value="selected"
          :disabled="busy"
          @change="onSelect"
        >
          <option value="">{{ t('ui.devices.profiles.editing_none') }}</option>
          <option v-for="name in names" :key="name" :value="name">{{ name }}</option>
        </select>
      </SettingRow>
    </div>

    <div class="client-profiles__actions">
      <AppButton
        variant="secondary"
        size="compact"
        icon="plus"
        :label="t('ui.devices.profiles.create')"
        :disabled="busy || atLimit"
        @click="openName('create', $event)"
      />
      <AppButton
        variant="secondary"
        size="compact"
        icon="copy"
        :label="t('ui.devices.profiles.duplicate')"
        :disabled="busy || atLimit || !selected"
        @click="openName('duplicate', $event)"
      />
      <AppButton
        variant="secondary"
        size="compact"
        icon="edit"
        :label="t('ui.devices.profiles.rename')"
        :disabled="busy || !selected"
        @click="openName('rename', $event)"
      />
      <AppButton
        variant="tertiary"
        size="compact"
        icon="trash"
        :label="t('ui.devices.profiles.delete')"
        :disabled="busy || !selected"
        @click="deleteOpen = true"
      />
    </div>

    <div v-if="mode" class="client-profiles__name">
      <div class="vs-field">
        <label class="vs-field__label" :for="nameId">
          {{ t('ui.devices.profiles.name_label') }}
        </label>
        <input
          :id="nameId"
          ref="nameElement"
          v-model="nameInput"
          class="vs-input"
          autocomplete="off"
          :aria-invalid="visibleProblem ? 'true' : undefined"
          :aria-describedby="visibleProblem ? errorId : undefined"
          :disabled="busy"
          @input="submitProblem = null"
          @keydown.enter.prevent="submitName"
          @keydown.esc.stop.prevent="closeName"
        />
        <span v-if="visibleProblem" :id="errorId" class="vs-field__error">
          {{ problemText(visibleProblem) }}
        </span>
      </div>
      <div class="client-profiles__name-actions">
        <AppButton
          variant="primary"
          size="compact"
          :label="t(`ui.devices.profiles.name_submit_${mode}`)"
          :disabled="busy || Boolean(nameProblem)"
          @click="submitName"
        />
        <AppButton
          variant="tertiary"
          size="compact"
          :label="t('_common.cancel')"
          @click="closeName"
        />
      </div>
    </div>

    <p class="client-profiles__hint">{{ t('ui.devices.profiles.hint') }}</p>
    <p v-if="atLimit" class="client-profiles__hint">
      {{ t('ui.devices.profiles.limit_note', { max: MAX_OVERRIDE_PROFILES }) }}
    </p>
    <div class="vs-sr-only" role="status" aria-live="polite">{{ announcement }}</div>

    <ConfirmDialog
      v-model:open="deleteOpen"
      :title="t('ui.devices.profiles.delete_title', { name: selected })"
      :description="t('ui.devices.profiles.delete_description')"
      :confirm-label="t('ui.devices.profiles.delete_confirm')"
      tone="danger"
      @confirm="confirmDelete"
    />
  </section>
</template>

<style scoped>
.client-profiles {
  display: grid;
  min-inline-size: 0;
  gap: var(--vs-space-12);
  padding: var(--vs-space-16);
  border: var(--vs-border-width) solid var(--vs-color-border-subtle);
  border-radius: var(--vs-radius-card);
  background: var(--vs-color-bg-surface);
}

.client-profiles__heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--vs-space-12);
}

.client-profiles__heading h3 {
  color: var(--vs-color-text-primary);
  font-size: var(--vs-type-size-control);
}

.client-profiles__heading p,
.client-profiles__hint {
  margin: 0;
  margin-block-start: var(--vs-space-4);
  color: var(--vs-color-text-secondary);
  font-size: var(--vs-type-size-metadata);
  line-height: var(--vs-type-line-height-metadata);
}

.client-profiles__actions,
.client-profiles__name-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vs-space-8);
}

.client-profiles__name {
  display: grid;
  max-inline-size: 30rem;
  gap: var(--vs-space-12);
  padding: var(--vs-space-12);
  border: var(--vs-border-width) solid var(--vs-color-border-subtle);
  border-radius: var(--vs-radius-control);
  background: var(--vs-color-bg-subtle);
}

@media (max-width: 47.999rem) {
  .client-profiles {
    padding: var(--vs-space-12);
  }

  .client-profiles__heading {
    display: grid;
  }
}
</style>
