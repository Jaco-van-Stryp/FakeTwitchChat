import { Component } from '@angular/core';
import { TwitchChat } from './twitch-chat/twitch-chat';

@Component({
  selector: 'app-root',
  imports: [TwitchChat],
  template: '<app-twitch-chat />',
})
export class App {}
