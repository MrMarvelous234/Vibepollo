#!/usr/bin/env python3
"""Exercise the production access toggle against controlled persistence edges."""
from pathlib import Path
import argparse
import re
import subprocess
import tempfile
parser=argparse.ArgumentParser()
parser.add_argument('--compiler',default='c++')
parser.add_argument('--json-include',action='append',default=[])
args=parser.parse_args()
root=Path(__file__).resolve().parents[2]
s=(root/'src/nvhttp.cpp').read_text()
a=s.index('  bool set_client_enabled(')
b=s.index('  bool set_client_sleep_allowed(',a)
method=s[a:b]
code=r'''
#include <atomic>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>
using namespace std::literals;
#define CHECK(x) do { if (!(x)) {std::cerr << "failed: " #x << '\n';std::exit(1);} } while(false)
std::ostringstream logs;
#define BOOST_LOG(x) logs
namespace config { namespace flag { constexpr int FRESH_STATE=0; } struct {bool flags[1]{};} sunshine; }
namespace host_stream_control { struct activity_guard_t {operator bool()const {return true;}}; }
namespace statefile { std::mutex state; std::mutex &state_mutex(){return state;} void migrate_recent_state_keys(){} }
struct Client { std::string uuid; bool enabled=true; unsigned perm=4; };
struct { std::vector<std::shared_ptr<Client>> named_devices; } client_root;
std::mutex client_mutex;
std::atomic<bool> authorization_state_ready=true;
bool save_ok=true;
std::vector<Client> persisted;
auto save_state_snapshot_locked(const auto &root) {
 if(!save_ok) return false;
 persisted.clear();for(auto &p:root.named_devices)persisted.push_back(*p);return true;
}
std::vector<std::string> revoked;
void revoke_paired_client_access(std::string_view uuid) {
 CHECK(client_mutex.try_lock());client_mutex.unlock();
 CHECK(statefile::state.try_lock());statefile::state.unlock();
 revoked.emplace_back(uuid);
}
METHOD
int main() {
 auto first=std::make_shared<Client>(Client{"first",true,4});
 auto second=std::make_shared<Client>(Client{"second",true,8});
 client_root.named_devices={first,second};
 CHECK(set_client_enabled("first",false));
 CHECK(!first->enabled && first->perm==4 && second->enabled && second->perm==8);
 CHECK(!persisted[0].enabled && persisted[0].perm==4);
 *first=persisted[0]; // simulated reload of the persisted production mutation
 CHECK(set_client_enabled("first",true));
 CHECK(first->enabled && first->perm==4);
 save_ok=false;
 CHECK(!set_client_enabled("first",false));
 CHECK(!first->enabled && first->perm==4 && revoked.back()=="first");
 CHECK(!set_client_enabled("first",true));
 CHECK(!first->enabled && first->perm==4);
 save_ok=true;
 first->perm=0;
 CHECK(set_client_enabled("first",true));
 CHECK(first->enabled && first->perm==0);
 CHECK(!set_client_enabled("missing",false));
 authorization_state_ready=false;
 CHECK(!set_client_enabled("first",true));
 std::cout << "production client access mutation tests passed\n";
}
'''.replace('METHOD',method)
handler_source=(root/'src/confighttp.cpp').read_text()
a=handler_source.index('  void updateClient(')
b=handler_source.index('  void unpair(',a)
handler=handler_source[a:b]
# The alias and the name rules are production text, not stand-ins.
override_profiles_alias=re.search(r'  using override_profiles_t = [^;]+;',(root/'src/crypto.h').read_text()).group(0)
policy_header=(root/'src/client_override_profile_policy.h').as_posix()
api_edges=r'''
#include <nlohmann/json.hpp>
#include <optional>
#include <sstream>
#include <tuple>
#include <unordered_map>
#include "POLICY_HEADER"
namespace crypto {enum class PERM:unsigned {_no=0,_all=0x07ffffff};
OVERRIDE_PROFILES_ALIAS
}
namespace util {template<class T> T get_non_string_json_value(const nlohmann::json &j,const std::string &key,T fallback) {return j.value(key,fallback);}}
int full_updates=0;
std::vector<std::string> calls;
struct {int count=0;std::string uuid;std::optional<crypto::override_profiles_t> profiles;std::optional<std::string> active;bool result=true;} profile_call;
struct {std::string name;unsigned perm=0;std::size_t do_cmds=0;bool legacy_ordering=false;bool client_commands=true;} last_update;
namespace nvhttp {
 using ::set_client_enabled;
 bool set_client_hdr_profile(const std::string&,const std::string&) {return true;}
 bool set_client_sleep_allowed(const std::string&,bool) {return true;}
 std::vector<int> extract_command_entries(const nlohmann::json &j,const std::string &key) {return std::vector<int>(j.contains(key)?j.at(key).size():0);}
 // The stored record deliberately differs from every handler default.
 nlohmann::json get_all_clients() {
  auto clients=nlohmann::json::array();
  for(auto &p:client_root.named_devices) clients.push_back({{"uuid",p->uuid},{"name","Stored "+p->uuid},{"perm",p->perm},{"display_mode","1920x1080x60"},{"enable_legacy_ordering",false},{"allow_client_commands",false},{"do",{{{"cmd","stored"},{"elevated",false}}}}});
  return clients;
 }
 bool set_client_override_profiles(std::string_view uuid,std::optional<crypto::override_profiles_t> profiles,std::optional<std::string> active) {
  ++profile_call.count;calls.push_back("profiles");
  profile_call.uuid=uuid;profile_call.profiles=std::move(profiles);profile_call.active=std::move(active);
  return profile_call.result;
 }
 template<class... T> bool update_device_info(T&&...args) {
  ++full_updates;calls.push_back("update");
  if constexpr(sizeof...(T)==13) {
   auto fields=std::forward_as_tuple(args...);
   last_update={std::get<1>(fields),static_cast<unsigned>(std::get<6>(fields)),std::get<4>(fields).size(),std::get<7>(fields),std::get<8>(fields)};
  }
  return true;
 }
}
struct Response {nlohmann::json output;bool bad=false;};
struct Request {std::stringstream content;};
using resp_https_t=Response*;using req_https_t=Request*;
bool validateContentType(Response*,Request*,const char*) {return true;}
bool authenticate(Response*,Request*) {return true;}
void print_req(Request*) {}
void send_response(Response*r,const nlohmann::json &out) {r->output=out;}
void bad_request(Response*r,Request*,const char*) {r->bad=true;}
HANDLER
Response request(const nlohmann::json &body) {
 Response result;Request input;input.content<<body.dump();updateClient(&result,&input);return result;
}
void test_override_profiles() {
 using nlohmann::json;
 const int updates_before=full_updates;
 const auto updates=[&]{return full_updates-updates_before;};
 const auto reset=[&]{profile_call=decltype(profile_call){};calls.clear();};
 // Profile keys alone are not extended fields: the narrow path never rewrites the record.
 reset();
 auto response=request({{"uuid","first"},{"active_override_profile","Quiet"}});
 CHECK(!response.bad && updates()==0 && profile_call.count==1 && profile_call.uuid=="first");
 CHECK(!profile_call.profiles && profile_call.active==std::optional<std::string>{"Quiet"});
 CHECK(response.output["profiles_updated"]==true && response.output["status"]==true);
 reset();
 response=request({{"uuid","first"},{"active_override_profile",""}});
 CHECK(updates()==0 && profile_call.count==1 && profile_call.active==std::optional<std::string>{""} && !profile_call.profiles);
 // Values are stringified like config_overrides: strings as-is, otherwise dumped, null and empty keys skipped.
 reset();
 response=request({{"uuid","first"},{"override_profiles",{{"Quiet",{{"encoder","nvenc"},{"max_bitrate",20000},{"nvenc_force_split_encode",true},{"skipped",nullptr},{"",1}}},{"Empty",json::object()}}}});
 CHECK(!response.bad && updates()==0 && profile_call.count==1 && !profile_call.active && profile_call.profiles);
 CHECK(profile_call.profiles->size()==2 && profile_call.profiles->at("Empty").empty());
 const auto &quiet=profile_call.profiles->at("Quiet");
 CHECK(quiet.size()==3 && quiet.at("encoder")=="nvenc" && quiet.at("max_bitrate")=="20000" && quiet.at("nvenc_split_encode")=="true");
 CHECK(response.output["profiles_updated"]==true && response.output["status"]==true);
 // null removes every profile; both keys reach the backend in one call.
 reset();
 response=request({{"uuid","first"},{"override_profiles",nullptr},{"active_override_profile",""}});
 CHECK(profile_call.count==1 && profile_call.profiles && profile_call.profiles->empty() && profile_call.active==std::optional<std::string>{""});
 // Names are matched exactly; the longest accepted name is 64 bytes.
 reset();
 response=request({{"uuid","first"},{"override_profiles",{{std::string(64,'x'),json::object()},{"Two words",json::object()}}}});
 CHECK(!response.bad && profile_call.count==1 && profile_call.profiles->size()==2);
 // Malformed input is a 400 and nothing is mutated, even when the same body also edits the record.
 const std::vector<json> malformed={
  {{"override_profiles","text"}},{{"override_profiles",json::array()}},{{"override_profiles",5}},
  {{"override_profiles",{{"Quiet",5}}}},{{"override_profiles",{{"Quiet",nullptr}}}},{{"override_profiles",{{"Quiet",json::array()}}}},
  {{"override_profiles",{{"",json::object()}}}},{{"override_profiles",{{" Quiet",json::object()}}}},{{"override_profiles",{{"Quiet ",json::object()}}}},
  {{"override_profiles",{{"Qu\tiet",json::object()}}}},{{"override_profiles",{{"Qu\x7f",json::object()}}}},{{"override_profiles",{{std::string(65,'x'),json::object()}}}},
  {{"active_override_profile",5}},{{"active_override_profile",nullptr}},{{"active_override_profile",json::array()}},{{"active_override_profile",true}},
 };
 for(const auto &fragment:malformed) {
  for(const bool with_record_edit:{false,true}) {
   reset();
   json body=fragment;body["uuid"]="first";
   if(with_record_edit) {body["name"]="Edited";body["config_overrides"]={{"max_bitrate","1"}};}
   response=request(body);
   CHECK(response.bad && profile_call.count==0 && updates()==0 && calls.empty());
  }
 }
 json too_many=json::object();
 for(int i=0;i<17;++i) too_many["profile "+std::to_string(i)]=json::object();
 reset();
 response=request({{"uuid","first"},{"override_profiles",too_many}});
 CHECK(response.bad && profile_call.count==0 && updates()==0);
 too_many.erase("profile 16");
 response=request({{"uuid","first"},{"override_profiles",too_many}});
 CHECK(!response.bad && profile_call.count==1 && profile_call.profiles->size()==16);
 // A rejected selection or an unknown client is status false, not a 400, and reports profiles_updated.
 reset();profile_call.result=false;
 response=request({{"uuid","first"},{"active_override_profile","Missing"}});
 CHECK(!response.bad && response.output["profiles_updated"]==false && response.output["status"]==false && updates()==0);
 // Existing processing runs first, then exactly one profile call.
 reset();profile_call.result=true;
 response=request({{"uuid","first"},{"name","Edited name"},{"config_overrides",{{"max_bitrate","20000"}}},{"override_profiles",{{"Quiet",{{"max_bitrate","20000"}}}}},{"active_override_profile","Quiet"}});
 CHECK(!response.bad && updates()==2 && profile_call.count==1);
 CHECK((calls==std::vector<std::string>{"update","update","profiles"}));
 CHECK(response.output["profiles_updated"]==true && response.output["status"]==true);
 // A failed profile call fails the whole request.
 reset();profile_call.result=false;
 response=request({{"uuid","first"},{"name","Edited name"},{"override_profiles",nullptr}});
 CHECK(response.output["status"]==false && response.output["profiles_updated"]==false && calls.back()=="profiles");
 // Requests without profile keys never reach the profile call or report it.
 reset();profile_call.result=true;
 response=request({{"uuid","first"},{"config_overrides",{{"max_bitrate","20000"}}}});
 CHECK(profile_call.count==0 && !response.output.contains("profiles_updated"));
 response=request({{"uuid","first"},{"enabled",true}});
 CHECK(profile_call.count==0 && !response.output.contains("profiles_updated"));
 // The narrow path combines the profile call with the other narrow fields.
 reset();
 const int narrow_updates=updates();
 response=request({{"uuid","first"},{"enabled",true},{"active_override_profile","Quiet"}});
 CHECK(updates()==narrow_updates);
 CHECK(profile_call.count==1 && response.output["enabled_updated"]==true && response.output["profiles_updated"]==true && response.output["status"]==true);
}
void test_api() {
 auto first=std::make_shared<Client>(Client{"first",true,4});
 auto second=std::make_shared<Client>(Client{"second",true,8});
 client_root.named_devices={first,second};
 auto response=request({{"uuid","first"},{"enabled",false}});
 CHECK(!response.bad && response.output["status"]==true && response.output["enabled_updated"]==true);
 CHECK(!first->enabled && first->perm==4 && second->enabled && full_updates==0);
 response=request({{"uuid","first"},{"enabled",true}});
 CHECK(response.output["status"]==true && first->enabled && first->perm==4 && full_updates==0);
 response=request({{"uuid","first"},{"enabled","false"}});
 CHECK(response.bad && first->enabled && full_updates==0);
 response=request({{"uuid","first"},{"enabled",false},{"hdr_profile","profile"},{"allow_sleep",false}});
 CHECK(response.output["status"]==true && !first->enabled && first->perm==4 && full_updates==0);
 response=request({{"uuid","first"},{"enabled",true},{"name","Edited name"},{"perm",4}});
 CHECK(response.output["status"]==true && response.output["enabled_updated"]==true && first->enabled && full_updates==1);
 CHECK(last_update.name=="Edited name" && last_update.perm==4);
 // Fields the caller supplies win; fields it omits keep their stored values.
 CHECK(last_update.do_cmds==1 && !last_update.legacy_ordering && !last_update.client_commands);
 response=request({{"uuid","second"},{"config_overrides",{{"max_bitrate","20000"}}}});
 CHECK(!response.bad && response.output["status"]==true && full_updates==3);
 CHECK(last_update.name=="Stored second" && last_update.perm==8 && last_update.do_cmds==1);
 CHECK(!last_update.legacy_ordering && !last_update.client_commands);
 response=request({{"uuid","second"},{"perm",0},{"do",nlohmann::json::array()},{"allow_client_commands",true}});
 CHECK(last_update.name=="Stored second" && last_update.perm==0 && last_update.do_cmds==0 && last_update.client_commands);
 response=request({{"uuid","missing"},{"enabled",false}});
 CHECK(response.output["status"]==false);
 test_override_profiles();
 std::cout<<"production client access HTTP handler tests passed\n";
}
'''.replace('HANDLER',handler).replace('OVERRIDE_PROFILES_ALIAS',override_profiles_alias).replace('POLICY_HEADER',policy_header)
api_code=code[:code.index('int main()')]+api_edges+'int main(){test_api();}\n'
with tempfile.TemporaryDirectory(prefix='client-enabled-') as tmp:
 p=Path(tmp);(p/'test.cpp').write_text(code)
 subprocess.run([args.compiler,'-std=c++23','-DNDEBUG','-O2','-Wall','-Wextra','-Werror',str(p/'test.cpp'),'-o',str(p/'test')],check=True)
 subprocess.run([str(p/'test')],check=True)

with tempfile.TemporaryDirectory(prefix='client-enabled-api-') as tmp:
 p=Path(tmp);(p/'test.cpp').write_text(api_code)
 includes=[flag for group in args.json_include for directory in group.split(';') if directory for flag in ['-I',directory]]
 subprocess.run([args.compiler,'-std=c++23','-DNDEBUG','-O2','-Wall','-Wextra','-Werror',*includes,str(p/'test.cpp'),'-o',str(p/'test')],check=True)
 subprocess.run([str(p/'test')],check=True)
