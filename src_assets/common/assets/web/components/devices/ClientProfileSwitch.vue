<script setup lang="ts">
// One-step switch between a client's named override profiles. Native radios or a
// native select carry the keyboard behavior; the parent performs the request.
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { UiIcon } from '@/components/ui';
import { profileNames, type OverrideProfiles } from '@/utils/clientOverrideProfiles';

const SEGMENTED_LIMIT = 4;

const props = defineProps<{
  profiles: OverrideProfiles;
  active: string;
  busy: boolean;
  controlIdPrefix: string;
}>();

const emit = defineEmits<{
  select: [name: string];
}>();

const { t } = useI18n();

const root = ref<HTMLElement | null>(null);
const names = computed(() => profileNames(props.profiles));
const segmented = computed(() => names.value.length <= SEGMENTED_LIMIT);
const labelId = computed(() => `${props.controlIdPrefix}-label`);
const noteId = computed(() => `${props.controlIdPrefix}-note`);
const selectId = computed(() => `${props.controlIdPrefix}-select`);
let restoreFocus = false;

function choose(name: string): void {
  if (props.busy || name === props.active) return;
  restoreFocus = root.value?.contains(document.activeElement) ?? false;
  emit('select', name);
}

function onSelectChange(event: Event): void {
  const select = event.target as HTMLSelectElement;
  const name = select.value;
  // The list shows what the host holds until it confirms the switch.
  select.value = props.active;
  choose(name);
}

// Disabling the focused control drops focus; put it back once the request ends.
watch(
  () => props.busy,
  async (busy) => {
    if (busy || !restoreFocus) return;
    restoreFocus = false;
    await nextTick();
    root.value?.querySelector<HTMLElement>('input:checked, select')?.focus();
  },
);
</script>

<template>
  <div ref="root" class="profile-switch">
    <div class="profile-switch__heading">
      <label v-if="!segmented" :id="labelId" class="profile-switch__label" :for="selectId">
        {{ t('ui.devices.profiles.row_label') }}
      </label>
      <span v-else :id="labelId" class="profile-switch__label">
        {{ t('ui.devices.profiles.row_label') }}
      </span>
      <span class="profile-switch__active">
        {{
          active
            ? t('ui.devices.profiles.row_active', { name: active })
            : t('ui.devices.profiles.active_none')
        }}
      </span>
    </div>

    <div
      v-if="segmented"
      class="profile-switch__segments"
      role="radiogroup"
      :aria-labelledby="labelId"
      :aria-describedby="noteId"
    >
      <label v-for="name in names" :key="name" class="profile-switch__option">
        <input
          class="profile-switch__input"
          type="radio"
          :name="`${controlIdPrefix}-profile`"
          :value="name"
          :checked="name === active"
          :disabled="busy"
          @click.prevent="choose(name)"
        />
        <UiIcon v-if="name === active" name="check" :size="14" aria-hidden="true" />
        <span class="profile-switch__text">{{ name }}</span>
      </label>
    </div>
    <select
      v-else
      :id="selectId"
      class="vs-select profile-switch__select"
      :value="active"
      :disabled="busy"
      :aria-describedby="noteId"
      @change="onSelectChange"
    >
      <option v-if="!active" value="" disabled>{{ t('ui.devices.profiles.active_none') }}</option>
      <option v-for="name in names" :key="name" :value="name">{{ name }}</option>
    </select>

    <p :id="noteId" class="profile-switch__note">{{ t('ui.devices.profiles.apply_note') }}</p>
  </div>
</template>

<style scoped>
.profile-switch {
  display: grid;
  min-inline-size: 0;
  gap: var(--vs-space-8);
}

.profile-switch__heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--vs-space-4) var(--vs-space-12);
}

.profile-switch__label {
  color: var(--vs-color-text-primary);
  font-size: var(--vs-type-size-control);
  font-weight: var(--vs-type-weight-medium);
}

.profile-switch__active,
.profile-switch__note {
  min-inline-size: 0;
  margin: 0;
  color: var(--vs-color-text-secondary);
  font-size: var(--vs-type-size-metadata);
  overflow-wrap: anywhere;
}

.profile-switch__segments {
  display: flex;
  flex-wrap: wrap;
  gap: var(--vs-space-8);
}

.profile-switch__option {
  position: relative;
  display: inline-flex;
  min-block-size: var(--vs-size-control-md);
  min-inline-size: 0;
  max-inline-size: 100%;
  align-items: center;
  gap: var(--vs-space-4);
  padding-inline: var(--vs-space-12);
  border: var(--vs-border-width) solid var(--vs-color-border-strong);
  border-radius: var(--vs-radius-control);
  background: var(--vs-color-bg-canvas);
  color: var(--vs-color-text-primary);
  font-size: var(--vs-type-size-control);
  cursor: pointer;
}

.profile-switch__option:hover:not(:has(input:disabled)) {
  border-color: var(--vs-color-accent-default);
}

.profile-switch__option:has(input:checked) {
  border-color: var(--vs-color-accent-default);
  background: var(--vs-color-accent-default);
  color: var(--vs-color-text-on-accent);
  font-weight: var(--vs-type-weight-semibold);
}

.profile-switch__option:has(input:focus-visible) {
  outline: var(--vs-focus-width) solid var(--vs-color-focus);
  outline-offset: var(--vs-focus-offset);
}

.profile-switch__option:has(input:disabled) {
  background: var(--vs-color-bg-subtle);
  color: var(--vs-color-text-secondary);
  cursor: not-allowed;
}

.profile-switch__option:has(input:checked:disabled) {
  background: var(--vs-color-accent-default);
  color: var(--vs-color-text-on-accent);
}

.profile-switch__input {
  position: absolute;
  inset: 0;
  inline-size: 100%;
  block-size: 100%;
  margin: 0;
  opacity: 0;
  cursor: inherit;
}

.profile-switch__text {
  min-inline-size: 0;
  overflow-wrap: anywhere;
}

.profile-switch__select {
  max-inline-size: 30rem;
}

@media (forced-colors: active) {
  .profile-switch__option:has(input:checked) {
    background: Highlight;
    color: HighlightText;
  }
}
</style>
