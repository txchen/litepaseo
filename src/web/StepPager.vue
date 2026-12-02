<script setup lang="ts">
import Icon from "./Icon.vue";
defineProps<{ index: number; count: number }>();
const emit = defineEmits<{ step: [index: number] }>();
</script>

<template>
  <div class="block-step-pager" role="group" aria-label="Tool steps">
    <button type="button" class="icon-btn" aria-label="Previous step" title="Previous step" :disabled="index <= 0" @click="emit('step', index - 1)"><Icon name="chevron-left" :size="14" /></button>
    <span>{{ index + 1 }} / {{ count }}</span>
    <button type="button" class="icon-btn" aria-label="Next step" title="Next step" :disabled="index >= count - 1" @click="emit('step', index + 1)"><Icon name="chevron-right" :size="14" /></button>
  </div>
</template>
