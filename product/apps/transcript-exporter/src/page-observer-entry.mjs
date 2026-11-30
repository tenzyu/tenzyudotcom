import {observeFetch,CAPTURE_EVENT,READY_EVENT} from './page-observer.mjs';
observeFetch(window,record=>document.dispatchEvent(new CustomEvent(CAPTURE_EVENT,{detail:JSON.stringify(record)})));

document.dispatchEvent(new Event(READY_EVENT));
