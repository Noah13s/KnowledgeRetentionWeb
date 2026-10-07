import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.knowledgeretention.app',
  appName: 'knowledgeretention',
  webDir: 'dist',
  plugins: {
    // Browser fetch supports cancellation when switching to offline mode.
    // Explicit CapacitorHttp calls (Drive uploads) remain available.
    CapacitorHttp: { enabled: false },
    SocialLogin: {
      providers: {
        google: true,
        facebook: false,
        apple: false,
        twitter: false
      },
      logLevel: 1 // Warnings and errors only
    }
  }
};

export default config;
