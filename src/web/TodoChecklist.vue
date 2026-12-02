<script setup lang="ts">
import { computed, useSlots } from "vue";
import Icon from "./Icon.vue";
import type { todoContent } from "./block-content.ts";
const props = defineProps<{ todo: ReturnType<typeof todoContent>; collapsed?: boolean; heading?: string }>();
const slots = useSlots();
const total = computed(() => props.todo.items.length);
</script>

<template>
  <div class="todo-title">
    <Icon v-if="total && todo.completed === total" name="check" class="todo-complete" :size="16" />
    <svg v-else width="16" height="16" viewBox="0 0 16 16" class="todo-progress-ring" fill="none" stroke-width="1.6" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <circle class="todo-progress-value" cx="8" cy="8" r="6" transform="rotate(-90 8 8)" pathLength="1" :stroke-dasharray="`${total ? todo.completed / total : 0} 1`" />
    </svg>
    <span class="todo-phase">{{ heading || todo.title }}</span>
    <span class="todo-count" :title="`${todo.completed} of ${total} tasks completed`">{{ todo.completed }} / {{ total }}</span>
    <span v-if="slots.actions" class="todo-actions"><slot name="actions" /></span>
  </div>
  <p v-if="!collapsed && heading && todo.title !== 'Plan'" class="todo-stage">{{ todo.title }}</p>
  <ul v-if="!collapsed && total" class="todo-items">
    <li v-for="(t, i) in todo.items" :key="t.id ?? i" :class="{ done: t.completed, active: t.status === 'in_progress' }">
      <span class="check" :class="{ done: t.completed }" aria-hidden="true"></span>
      <div><span v-if="t.phaseName" class="todo-stage">{{ t.phaseName }} · </span><span class="todo-text">{{ t.text }}</span>
        <small v-if="t.status || t.blockerReason" class="todo-status" :class="{ 'is-blocked': t.blockerReason }">
          {{ [t.status?.replaceAll('_', ' '), t.blockerReason].filter(Boolean).join(' · ') }}
        </small>
      </div>
    </li>
  </ul>
</template>
