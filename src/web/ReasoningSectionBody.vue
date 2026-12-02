<script setup lang="ts">
import { computed, ref } from "vue";
import { reasoningPreview } from "./reasoning-format.ts";
const props = defineProps<{ body: string }>();
const expanded = ref(false);
const preview = computed(() => reasoningPreview(props.body));
const long = computed(() => preview.value.length < props.body.length);
</script>

<template>
  <div v-if="body" class="reasoning-prose">{{ expanded || !long ? body : preview + "…" }}</div>
  <button v-if="long" type="button" class="btn btn-ghost reasoning-more" :aria-expanded="expanded" @click="expanded = !expanded">
    {{ expanded ? "Show less" : "Show more" }}
  </button>
</template>
