import { createApp } from 'vue';
import naive from 'naive-ui';
import App from '../../components/main/App.vue';
import '../../styles/global.scss';

createApp(App).use(naive).mount('#app');
