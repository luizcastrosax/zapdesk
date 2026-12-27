export async function connect(args,env,save){
 const {code,waba,phone}=args;
 const version=env('ZD_GRAPH_VERSION');
 if(!/^v\d+\.\d+$/.test(version)||!/^\d+$/.test(waba)||!/^\d+$/.test(phone)||!code||!env('ZD_APP_SECRET'))throw Error('configuration');
 const graph='https://graph.facebook.com/'+version+'/';
 const res=await fetch(graph+'oauth/access_token',{method:'POST',body:new URLSearchParams({
   client_id:env('ZD_APP_ID'),client_secret:env('ZD_APP_SECRET'),code
 })});
 const token=(await res.json()).access_token;
 if(!res.ok||!token)throw Error('exchange');
 const headers={Authorization:'Bearer '+token};
 const list=await fetch(graph+waba+'/phone_numbers?fields=id,display_phone_number,is_on_biz_app,platform_type',{headers});
 const number=(await list.json()).data?.find(n=>n.id===phone);
 if(!list.ok||!number||number.is_on_biz_app!==true||number.platform_type!=='CLOUD_API'||
   number.display_phone_number.replace(/\D/g,'')!==env('ZD_BUSINESS_PHONE'))throw Error('number');
 await save(token);
 const sub=await fetch(graph+waba+'/subscribed_apps',{method:'POST',headers});
 if(!sub.ok||!(await sub.json()).success)throw Error('subscription');
 return {channel:phone};
}