import { bootstrapApplication } from '@angular/platform-browser';
import { provideIonicAngular } from '@ionic/angular/standalone';
import { AppComponent } from './app/app.component';

if (document.querySelector('meta[name="mywords-static"][content="true"]') && 'serviceWorker' in navigator) {
  const workerUrl = new URL('service-worker.js', document.baseURI);
  void navigator.serviceWorker.register(workerUrl).catch((error) => {
    console.error('Could not set up MyWords for offline use.', error);
  });
}

void bootstrapApplication(AppComponent, {
  providers: [provideIonicAngular({ mode: 'ios' })],
}).catch(console.error);
