<script setup lang="ts">
defineProps<{ name: "runs" | "workspaces" | "devices" | "settings" | "agents" | "flows" | "inbox" | "plus" | "search" | "bell" | "overview" | "more" | "sidebar" | "panel-right" | "mic" | "stop" }>();
</script>

<template>
  <!-- Decorative: the label next to it carries the meaning. -->
  <svg class="nav-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path v-if="name === 'runs'" d="M8 5.5v13l11-6.5z" />
    <path v-else-if="name === 'workspaces'" d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <g v-else-if="name === 'devices'"><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></g>
    <g v-else-if="name === 'agents'"><circle cx="6" cy="5.5" r="2" /><circle cx="6" cy="18.5" r="2" /><circle cx="18" cy="9" r="2" /><path d="M6 7.5v9M18 11c0 3-6 2-12 5" /></g>
    <g v-else-if="name === 'flows'"><rect x="3.5" y="4" width="6" height="5" rx="1.2" /><rect x="14.5" y="4" width="6" height="5" rx="1.2" /><rect x="9" y="15" width="6" height="5" rx="1.2" /><path d="M6.5 9v2.5h11V9M12 11.5V15" /></g>
    <g v-else-if="name === 'inbox'"><path d="M4 13l2.5-7.5h11L20 13v5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z" /><path d="M4 13h4.5l1 2.5h5l1-2.5H20" /></g>
    <path v-else-if="name === 'plus'" d="M12 5v14M5 12h14" />
    <g v-else-if="name === 'search'"><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></g>
    <g v-else-if="name === 'more'"><circle cx="5.5" cy="12" r="1.6" fill="currentColor" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><circle cx="18.5" cy="12" r="1.6" fill="currentColor" /></g>
    <g v-else-if="name === 'overview'"><rect x="4" y="12" width="3.5" height="8" rx="1" /><rect x="10.25" y="7" width="3.5" height="13" rx="1" /><rect x="16.5" y="4" width="3.5" height="16" rx="1" /></g>
    <g v-else-if="name === 'sidebar'"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></g>
    <g v-else-if="name === 'panel-right'"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></g>
    <g v-else-if="name === 'bell'"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></g>
    <g v-else-if="name === 'mic'"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" /></g>
    <rect v-else-if="name === 'stop'" x="6" y="6" width="12" height="12" rx="2.5" />
    <g v-else><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></g>
  </svg>
</template>
