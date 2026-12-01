import { createApp } from 'vue';
import naive from 'naive-ui';
import App from '../../components/main/App.vue';
import '../../styles/global.css';

createApp(App).use(naive).mount('#app');
