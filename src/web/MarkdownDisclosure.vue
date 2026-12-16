<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { disclosures } from "./disclosure-store.ts";

const props = defineProps<{ storageKey: string; summary: string; initial: boolean; body: string; rewrite: (text: string) => string }>();
const emit = defineEmits<{ decorate: [] }>();
const open = ref(disclosures.get(props.storageKey) ?? props.initial);
const content = computed(() => props.rewrite(props.body));
watch(() => props.storageKey, key => {
  open.value = disclosures.get(key) ?? props.initial;
});
function toggle(event: Event) {
  const expanded = (event.currentTarget as HTMLDetailsElement).open;
  if (expanded === open.value) return;
  open.value = expanded;
  disclosures.set(props.storageKey, expanded);
  emit("decorate");
}
</script>

<template>
  <details class="markdown-disclosure" :open="open" @toggle="toggle">
    <summary>{{ summary }}</summary>
    <slot v-if="open" :content="content" />
  </details>
</template>
