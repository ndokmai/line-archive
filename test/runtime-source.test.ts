import {test} from 'node:test';import assert from 'node:assert/strict';
import {runtimeBridge,type RuntimeSnapshot} from '../src/runtime-source.js';
function read(state:any,selectedIds=['friend','group'],expectedAccount='self'){
 const previous=globalThis.document;
 const store={getState:()=>state,dispatch:()=>{throw new Error('Must not dispatch.');},subscribe:()=>{throw new Error('Snapshot must not subscribe.');}};
 globalThis.document={getElementById:()=>({'__reactContainer$test':{memoizedProps:{store}}})} as any;
 try{return runtimeBridge({mode:'snapshot',binding:'test',selectedIds,expectedAccount}) as RuntimeSnapshot;}finally{globalThis.document=previous;}
}
function fixture(){return {auth:{profile:{mid:'self',displayName:'Me'}},common:{isOffline:false,isSseDisconnected:false},contact:{entities:{contacts:{friend:{displayName:'Friend'}}}},talkChat:{entities:{talkChats:{group:{chatName:'Group'}}}},room:{entities:{}},messageBox:{entities:{messageBoxes:{friend:{id:'friend',midType:0,unreadCount:'2',lastMessages:['in']},group:{id:'group',midType:2,unreadCount:'1',lastMessages:['sticker']}}}},message:{entities:{messages:{in:{id:'in',from:'friend',to:'self',toType:0,createdTime:'1000',contentType:0,text:'สวัสดี'},out:{id:'out',from:'self',to:'friend',toType:0,createdTime:'1000',contentType:0,text:'Hello'},sticker:{id:'sticker',from:'member',to:'group',toType:2,createdTime:'2000',contentType:7,text:'',chunks:['secret'],contentMetadata:{STKID:'123',privateKey:'secret',signedUrl:'secret'}},unselected:{id:'hidden',from:'other',to:'self',toType:0,createdTime:'3000',contentType:0,text:'Do not return'}}}}};}
test('runtime snapshot scopes records, normalizes direct/group direction and excludes encryption material',()=>{
 const result=read(fixture());assert.equal(result.state,'ready');assert.equal(result.messages.length,3);
 assert.equal(result.messages.find(m=>m.id==='in')?.chatId,'friend');assert.equal(result.messages.find(m=>m.id==='in')?.direction,'incoming');
 assert.equal(result.messages.find(m=>m.id==='out')?.direction,'outgoing');
 assert.equal(result.messages.find(m=>m.id==='sticker')?.type,'sticker');
 assert.deepEqual(result.messages.find(m=>m.id==='sticker')?.attachments,[{type:'sticker',STKID:'123'}]);
 assert.equal(JSON.stringify(result.messages).includes('secret'),false);
 assert.equal(read(fixture(),[]).messages.length,0);
});
test('runtime rejects wrong-account data and identifies login/transport/schema failures',()=>{
 assert.equal(read(fixture(),['friend'],'different').state,'account_changed');assert.equal(read(fixture(),['friend'],'different').messages.length,0);
 const offline=fixture();offline.common.isSseDisconnected=true;assert.equal(read(offline).state,'offline');
 const loggedOut=fixture();loggedOut.auth.profile.mid='';assert.equal(read(loggedOut).state,'login_required');
 const unsupported:any=fixture();delete unsupported.message.entities;assert.equal(read(unsupported).state,'unsupported');
});

test('chat discovery includes eligible contacts and joined groups without message boxes',()=>{
 const s:any=fixture();s.contact.contactList={data:['friend','older-contact','blocked']};s.contact.blockedContactList={data:['blocked']};
 s.contact.entities.contacts['older-contact']={displayName:'Older contact'};
 s.contact.entities.contacts['unrelated-member']={displayName:'Cached group member'};
 s.contact.entities.contacts['blocked']={displayName:'Blocked'};
 s.talkChat.talkChatList={data:{joinedList:['group','older-group'],invitedList:['invited']}};
 s.talkChat.entities.talkChats['older-group']={chatName:'Older group'};
 s.talkChat.entities.talkChats['invited']={chatName:'Invitation'};
 const r=read(s,[]);const ids=r.chats.map(c=>c.id);
 assert.ok(ids.includes('older-contact'));assert.ok(ids.includes('older-group'));
 assert.equal(ids.filter(id=>id==='friend').length,1);
 assert.equal(r.chats.find(c=>c.id==='older-contact')?.historyReady,false);
 assert.equal(r.chats.find(c=>c.id==='older-group')?.kind,'group');
 assert.equal(r.chats.find(c=>c.id==='friend')?.historyReady,true);
 assert.equal(ids.includes('blocked'),false);assert.equal(ids.includes('unrelated-member'),false);assert.equal(ids.includes('invited'),false);
 assert.equal(r.messages.length,0);
});
