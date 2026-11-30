#!/usr/bin/env python3
"""Exercise the production named override profile logic against controlled persistence edges."""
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
def between(text,first,last):
 a=text.index(first)
 return text[a:text.index(last,a)]
nvhttp=(root/'src/nvhttp.cpp').read_text()
# Production text; only the surrounding persistence, locking and logging edges are stand-ins.
sources={
 'ALIAS':re.search(r'  using override_profiles_t = [^;]+;',(root/'src/crypto.h').read_text()).group(0),
 'MERGE':between((root/'src/config.cpp').read_text(),'  void merge_config_overrides(','  ::input::guide_button_config_t guide_button_config_for_session('),
 'DROP':between((root/'src/paired_state_policy.h').read_text(),'  inline void drop_unusable_override_profiles(','  // Old property-tree writers'),
 'HELPERS':between(nvhttp,'    void store_override_profiles(','    bool save_state_snapshot_locked('),
 'SET':between(nvhttp,'  bool set_client_override_profiles(','  bool set_client_hdr_profile('),
 'UPDATE':between(nvhttp,'  bool update_device_info(\n    const std::string &uuid,\n    const std::string &name,\n    const std::string &display_mode,\n    const std::string &output_name_override,\n    const bool always_use_virtual_display,','  bool set_client_enabled('),
 'POLICY_HEADER':(root/'src/client_override_profile_policy.h').as_posix(),
}
code=r'''
#include <atomic>
#include <cstdlib>
#include <iostream>
#include <cstdio>
#include <iterator>
#include <memory>
#include <mutex>
#include <nlohmann/json.hpp>
#include <optional>
#include <sstream>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>
#include "@@POLICY_HEADER@@"
using namespace std::literals;
using nlohmann::json;
#define CHECK(...) do { if (!(__VA_ARGS__)) {std::cerr << "failed: " #__VA_ARGS__ " (line " << __LINE__ << ")\n";std::exit(1);} } while(false)
std::ostringstream logs;
#define BOOST_LOG(x) logs
namespace amf::lifecycle { std::string_view canonical_encoder_name(std::string_view name) {return name;} }
namespace nvenc { std::string_view canonical_encoder_name(std::string_view name) {return name=="NVENC"?"nvenc":name;} }
namespace config {
 namespace flag { constexpr int FRESH_STATE=0; }
 struct {bool flags[1]{};} sunshine;
@@MERGE@@
}
namespace crypto {
@@ALIAS@@
 struct named_cert_t {
  std::string name,uuid,display_mode,hdr_profile,output_name_override,virtual_display_mode_override,virtual_display_layout_override;
  bool always_use_virtual_display=false,prefer_10bit_sdr=false,requested_resolution_only=false;
  std::unordered_map<std::string,std::string> config_overrides;
  override_profiles_t override_profiles;
  std::string active_override_profile;
 };
}
namespace boost::algorithm {
 std::string trim_copy(const std::string &text) {
  const auto first=text.find_first_not_of(' ');
  return first==std::string::npos?std::string{}:text.substr(first,text.find_last_not_of(' ')-first+1);
 }
}
namespace statefile { std::mutex state; std::mutex &state_mutex(){return state;} int migrations=0; void migrate_recent_state_keys(){++migrations;} }
namespace nvhttp {
namespace pairing_policy { constexpr std::size_t max_paired_client_name_length=64; }
bool is_placeholder_client_name(const std::string &) {return false;}
struct { std::vector<std::shared_ptr<crypto::named_cert_t>> named_devices; } client_root;
std::mutex client_mutex;
std::atomic<bool> authorization_state_ready=true;
namespace state_policy {
@@DROP@@
}
@@HELPERS@@
bool save_ok=true;
int saves=0;
json persisted=json::array();
bool save_state_snapshot_locked(const auto &root) {
 if(!save_ok) return false;
 ++saves;persisted=json::array();
 for(auto &client:root.named_devices) {
  json node;node["uuid"]=client->uuid;
  if(!client->config_overrides.empty()) node["config_overrides"]=client->config_overrides;
  store_override_profiles(node,*client);
  persisted.push_back(node);
 }
 return true;
}
bool save_state() {
 std::lock_guard<std::mutex> lock(client_mutex);
 return save_state_snapshot_locked(client_root);
}
@@SET@@
@@UPDATE@@
using settings_t=std::unordered_map<std::string,std::string>;
using crypto::override_profiles_t;
std::shared_ptr<crypto::named_cert_t> make(const std::string &uuid) {
 auto client=std::make_shared<crypto::named_cert_t>();client->uuid=uuid;return client;
}
json state_of(const crypto::named_cert_t &client) {
 return {{"overrides",client.config_overrides},{"profiles",client.override_profiles},{"active",client.active_override_profile}};
}
// Mirrors the state loader: config_overrides is read before the profiles.
crypto::named_cert_t loaded(const json &node) {
 crypto::named_cert_t client;
 if(node.contains("config_overrides")) client.config_overrides=node["config_overrides"].get<settings_t>();
 load_override_profiles(node,client);
 return client;
}
bool set(std::string_view uuid,std::optional<override_profiles_t> profiles,std::optional<std::string> active) {
 return set_client_override_profiles(uuid,std::move(profiles),std::move(active));
}

void test_mutation() {
 auto first=make("first"),second=make("second");
 first->config_overrides={{"max_bitrate","10000"}};
 second->config_overrides={{"fps","30"}};
 client_root.named_devices={first,second};
 // Replacing the collection leaves the effective map and the selection alone.
 CHECK(set("first",override_profiles_t{{"Quiet",{{"max_bitrate","5000"}}},{"Fast",{{"max_bitrate","40000"},{"adapter_pnp_id","ignored"}}}},std::nullopt));
 CHECK(first->override_profiles.size()==2 && first->active_override_profile.empty());
 CHECK(first->config_overrides==settings_t{{"max_bitrate","10000"}});
 // Every map is normalised with the same rules as config_overrides.
 CHECK(first->override_profiles.at("Fast")==settings_t{{"max_bitrate","40000"}});
 CHECK(persisted[0]["override_profiles"]["Quiet"]["max_bitrate"]=="5000" && !persisted[0].contains("active_override_profile"));
 CHECK(!persisted[1].contains("override_profiles") && second->override_profiles.empty());
 // Switching copies the profile into the effective map and persists both.
 CHECK(set("first",std::nullopt,"Quiet"s));
 CHECK(first->active_override_profile=="Quiet" && first->config_overrides==settings_t{{"max_bitrate","5000"}});
 CHECK(persisted[0]["active_override_profile"]=="Quiet" && persisted[0]["config_overrides"]["max_bitrate"]=="5000");
 CHECK(second->config_overrides==settings_t{{"fps","30"}} && second->active_override_profile.empty());
 // An unknown name changes nothing and never reaches the save, alone or with a replacement.
 auto before=state_of(*first);
 int saves_before=saves;
 CHECK(!set("first",std::nullopt,"Missing"s));
 CHECK(!set("first",override_profiles_t{{"Other",{}}},"Missing"s));
 CHECK(!set("first",override_profiles_t{{"Other",{}}},"Quiet"s));
 CHECK(state_of(*first)==before && saves==saves_before);
 // Detaching keeps the effective map and the collection.
 CHECK(set("first",std::nullopt,""s));
 CHECK(first->active_override_profile.empty() && first->config_overrides==settings_t{{"max_bitrate","5000"}} && first->override_profiles.size()==2);
 CHECK(!persisted[0].contains("active_override_profile"));
 // Replacing the collection while a profile is active re-applies that profile's new map.
 CHECK(set("first",std::nullopt,"Fast"s));
 CHECK(first->config_overrides==settings_t{{"max_bitrate","40000"}});
 CHECK(set("first",override_profiles_t{{"Fast",{{"max_bitrate","1"}}},{"Extra",{}}},std::nullopt));
 CHECK(first->active_override_profile=="Fast" && first->config_overrides==settings_t{{"max_bitrate","1"}} && first->override_profiles.size()==2);
 // A replacement without the active profile detaches and keeps the effective map.
 CHECK(set("first",override_profiles_t{{"Extra",{}}},std::nullopt));
 CHECK(first->active_override_profile.empty() && first->config_overrides==settings_t{{"max_bitrate","1"}} && first->override_profiles.size()==1);
 CHECK(!persisted[0].contains("active_override_profile"));
 // Replacing and selecting in one call uses the new collection.
 CHECK(set("first",override_profiles_t{{"A",{{"x","1"}}},{"B",{{"x","2"}}}},"B"s));
 CHECK(first->active_override_profile=="B" && first->config_overrides==settings_t{{"x","2"}} && first->override_profiles.size()==2);
 // An empty collection removes every profile and the selection; the key is omitted when saved.
 CHECK(set("first",override_profiles_t{},std::nullopt));
 CHECK(first->override_profiles.empty() && first->active_override_profile.empty() && first->config_overrides==settings_t{{"x","2"}});
 CHECK(!persisted[0].contains("override_profiles") && !persisted[0].contains("active_override_profile"));
 // Passing nothing is a successful no-op save.
 saves_before=saves;
 CHECK(set("first",std::nullopt,std::nullopt) && saves==saves_before+1);
 // The collection limit and the name rules are enforced here as well.
 before=state_of(*first);
 override_profiles_t many;
 for(int i=0;i<17;++i) many["p"+std::to_string(i)]={};
 CHECK(!set("first",many,std::nullopt));
 many.erase("p16");
 CHECK(set("first",many,std::nullopt) && first->override_profiles.size()==16);
 CHECK(set("first",override_profiles_t{},std::nullopt));
 saves_before=saves;
 CHECK(!set("first",override_profiles_t{{" padded",{}}},std::nullopt));
 CHECK(!set("first",override_profiles_t{{"",{}}},std::nullopt));
 CHECK(!set("first",override_profiles_t{{"tab\t",{}}},std::nullopt));
 CHECK(!set("first",override_profiles_t{{std::string(65,'x'),{}}},std::nullopt));
 CHECK(saves==saves_before && first->override_profiles.empty());
 // An unknown client is not an error elsewhere and is never saved.
 CHECK(!set("missing",override_profiles_t{{"A",{}}},"A"s) && saves==saves_before);
 CHECK(first->override_profiles.empty() && second->override_profiles.empty());
}

void test_failed_save() {
 auto first=make("first");
 first->config_overrides={{"x","0"}};
 client_root.named_devices={first};
 CHECK(set("first",override_profiles_t{{"A",{{"x","1"}}},{"B",{{"x","2"}}}},"A"s));
 const auto before=state_of(*first);
 const auto stored=persisted;
 save_ok=false;
 CHECK(!set("first",std::nullopt,"B"s));
 CHECK(state_of(*first)==before);
 CHECK(!set("first",override_profiles_t{{"C",{{"x","3"}}}},"C"s));
 CHECK(state_of(*first)==before);
 CHECK(!set("first",override_profiles_t{{"C",{{"x","3"}}}},std::nullopt));
 CHECK(state_of(*first)==before);
 CHECK(!set("first",std::nullopt,""s));
 CHECK(state_of(*first)==before && persisted==stored);
 save_ok=true;
 CHECK(set("first",std::nullopt,"B"s) && first->config_overrides==settings_t{{"x","2"}});
}

void test_guards() {
 auto first=make("first");
 client_root.named_devices={first};
 authorization_state_ready=false;
 CHECK(!set("first",override_profiles_t{{"A",{}}},"A"s) && first->override_profiles.empty());
 // A transient state never writes, yet still takes the change.
 config::sunshine.flags[0]=true;
 const int saves_before=saves;
 CHECK(set("first",override_profiles_t{{"A",{{"x","1"}}}},"A"s));
 CHECK(saves==saves_before && first->active_override_profile=="A" && first->config_overrides==settings_t{{"x","1"}});
 config::sunshine.flags[0]=false;
 authorization_state_ready=true;
}

void test_write_through() {
 auto first=make("first");
 first->name="Client";
 client_root.named_devices={first};
 CHECK(set("first",override_profiles_t{{"Quiet",{{"max_bitrate","5000"}}},{"Fast",{{"max_bitrate","40000"}}}},"Quiet"s));
 // Plain writes keep the active profile equal to the effective map, after normalisation.
 CHECK(update_device_info("first","Client","","",false,"","",settings_t{{"max_bitrate","7000"},{"adapter_pnp_id","ignored"}},false,std::nullopt,std::nullopt));
 CHECK(first->config_overrides==settings_t{{"max_bitrate","7000"}});
 CHECK(first->override_profiles.at("Quiet")==first->config_overrides);
 CHECK(first->override_profiles.at("Fast")==settings_t{{"max_bitrate","40000"}});
 CHECK(persisted[0]["override_profiles"]["Quiet"]["max_bitrate"]=="7000" && persisted[0]["config_overrides"]["max_bitrate"]=="7000");
 // Clearing the overrides clears the active profile's map too.
 CHECK(update_device_info("first","Client","","",false,"","",settings_t{},false,std::nullopt,std::nullopt));
 CHECK(first->config_overrides.empty() && first->override_profiles.at("Quiet").empty() && first->active_override_profile=="Quiet");
 // A write without overrides leaves every profile alone.
 const auto before=state_of(*first);
 CHECK(update_device_info("first","Renamed","","",false,"","",std::nullopt,false,std::nullopt,std::nullopt));
 CHECK(state_of(*first)==before && first->name=="Renamed");
 // With no active profile the collection is not touched.
 CHECK(set("first",std::nullopt,""s));
 CHECK(update_device_info("first","Renamed","","",false,"","",settings_t{{"max_bitrate","9"}},false,std::nullopt,std::nullopt));
 CHECK(first->config_overrides==settings_t{{"max_bitrate","9"}} && first->override_profiles.at("Quiet").empty() && first->override_profiles.at("Fast")==settings_t{{"max_bitrate","40000"}});
}

void test_round_trip_and_load() {
 // Saved fields are omitted when empty and read back unchanged.
 crypto::named_cert_t plain;
 json node=json::object();
 store_override_profiles(node,plain);
 CHECK(node.empty());
 auto client=make("first");
 client->config_overrides={{"max_bitrate","5000"}};
 client->override_profiles={{"Quiet",{{"max_bitrate","5000"}}},{"Empty",{}},{"Fast",{{"max_bitrate","40000"}}}};
 client->active_override_profile="Quiet";
 node=json{{"config_overrides",client->config_overrides}};
 store_override_profiles(node,*client);
 CHECK(node["override_profiles"].size()==3 && node["override_profiles"]["Empty"].is_object() && node["active_override_profile"]=="Quiet");
 CHECK(state_of(loaded(json::parse(node.dump())))==state_of(*client));
 client->active_override_profile.clear();
 node=json{{"config_overrides",client->config_overrides}};
 store_override_profiles(node,*client);
 CHECK(!node.contains("active_override_profile") && loaded(node).active_override_profile.empty() && loaded(node).override_profiles.size()==3);

 // The effective map wins when an older build edited config_overrides alone.
 json stale={{"config_overrides",{{"max_bitrate","9000"}}},{"override_profiles",{{"Quiet",{{"max_bitrate","5000"}}},{"Fast",{{"max_bitrate","40000"}}}}},{"active_override_profile","Quiet"}};
 auto stale_client=loaded(stale);
 CHECK(stale_client.active_override_profile=="Quiet" && stale_client.config_overrides==settings_t{{"max_bitrate","9000"}});
 CHECK(stale_client.override_profiles.at("Quiet")==settings_t{{"max_bitrate","9000"}});
 CHECK(stale_client.override_profiles.at("Fast")==settings_t{{"max_bitrate","40000"}});
 // A selection that names no profile is cleared; the effective map stays.
 for(const json &active:{json("Missing"),json(""),json(5),json(nullptr),json::array(),json::object()}) {
  json record=stale;record["active_override_profile"]=active;
  const auto result=loaded(record);
  CHECK(result.active_override_profile.empty() && result.config_overrides==settings_t{{"max_bitrate","9000"}});
  CHECK(result.override_profiles.size()==2 && result.override_profiles.at("Quiet")==settings_t{{"max_bitrate","5000"}});
 }
 // Profiles are normalised like config_overrides on load.
 const auto normalised=loaded({{"override_profiles",{{"A",{{"adapter_pnp_id","ignored"},{"x","1"}}}}}});
 CHECK(normalised.override_profiles.at("A")==settings_t{{"x","1"}});

 // A wrong type anywhere is skipped instead of failing the record.
 for(const json &profiles:{json("text"),json(5),json(true),json(nullptr),json::array({1,2})}) {
  json record=stale;record["override_profiles"]=profiles;
  const auto result=loaded(record);
  CHECK(result.override_profiles.empty() && result.active_override_profile.empty() && result.config_overrides==settings_t{{"max_bitrate","9000"}});
 }
 const auto partial=loaded({{"override_profiles",{{"Text","x"},{"Number",3},{"Null",nullptr},{"List",json::array()},{"Good",{{"a","1"},{"b",2},{"c",nullptr},{"",{"x"}},{"d","4"}}}}}});
 CHECK(partial.override_profiles.size()==1 && partial.override_profiles.at("Good")==(settings_t{{"a","1"},{"d","4"}}) && partial.active_override_profile.empty());
 // Invalid names are dropped, valid ones kept.
 const auto names=loaded({{"override_profiles",{{"",json::object()},{" lead",json::object()},{"trail ",json::object()},{"tab\t",json::object()},{"del\x7f",json::object()},{std::string(65,'x'),json::object()},{std::string(64,'y'),json::object()},{"Two words",json::object()},{"caf\xc3\xa9",json::object()}}},{"active_override_profile"," lead"}});
 CHECK(names.override_profiles.size()==3 && names.override_profiles.contains(std::string(64,'y')) && names.override_profiles.contains("Two words") && names.override_profiles.contains("caf\xc3\xa9"));
 CHECK(names.active_override_profile.empty());
 // Anything beyond the limit is dropped; invalid names do not use up a place.
 json crowd=json::object();
 for(int i=0;i<24;++i) {
  char name[8];std::snprintf(name,sizeof name,"p%02d",i);
  crowd[name]={{"x",std::to_string(i)}};
  if(i%4==0) crowd[std::string(" bad")+name]=json::object();
 }
 const auto limited=loaded({{"override_profiles",crowd}});
 CHECK(limited.override_profiles.size()==16);
 CHECK(limited.override_profiles.contains("p00") && limited.override_profiles.contains("p15") && !limited.override_profiles.contains("p16"));
}

// What the validator drops must be exactly what the loader would skip, so the
// snapshot checks and the loader never disagree about a record.
void test_validator_drop() {
 const auto loaded_state=[](const json &device){return state_of(loaded(device));};
 json crowd=json::object();
 for(int i=0;i<20;++i) {char name[8];std::snprintf(name,sizeof name,"p%02d",i);crowd[name]={{"x",std::to_string(i)}};}
 crowd[" bad"]=json::object();
 crowd["Mixed"]={{"ok","1"},{"number",2},{"null",nullptr},{"",{"x"}}};
 crowd["Text"]="x";
 const std::vector<json> devices={
  {{"config_overrides",{{"x","1"}}},{"override_profiles",crowd},{"active_override_profile","p03"}},
  {{"config_overrides",{{"x","1"}}},{"override_profiles",crowd},{"active_override_profile","p19"}},
  {{"config_overrides",{{"x","1"}}},{"override_profiles",crowd},{"active_override_profile"," bad"}},
  {{"config_overrides",{{"x","1"}}},{"override_profiles","text"},{"active_override_profile","p03"}},
  {{"config_overrides",{{"x","1"}}},{"override_profiles",json::array({1})},{"active_override_profile","p03"}},
  {{"config_overrides",{{"x","1"}}},{"override_profiles",{{"A",{{"x","1"}}}}},{"active_override_profile",7}},
  {{"config_overrides",{{"x","1"}}},{"active_override_profile","A"}},
  {{"config_overrides",{{"x","1"}}},{"override_profiles",{{"A",{{"x","1"}}}}},{"active_override_profile",""}},
 };
 for(const auto &device:devices) {
  auto cleaned=device;
  nvhttp::state_policy::drop_unusable_override_profiles(cleaned);
  CHECK(loaded_state(cleaned)==loaded_state(device));
  // A second pass changes nothing, and the survivors satisfy the stored rules.
  auto again=cleaned;
  nvhttp::state_policy::drop_unusable_override_profiles(again);
  CHECK(again==cleaned);
  if(cleaned.contains("override_profiles")) {
   CHECK(cleaned["override_profiles"].is_object() && cleaned["override_profiles"].size()<=16);
   for(const auto &profile:cleaned["override_profiles"].items()) {
    CHECK(override_profile_policy::valid_name(profile.key()) && profile.value().is_object());
    for(const auto &setting:profile.value().items()) CHECK(!setting.key().empty() && setting.value().is_string());
   }
  }
  if(cleaned.contains("active_override_profile")) {
   CHECK(cleaned["active_override_profile"].is_string() && cleaned["override_profiles"].contains(cleaned["active_override_profile"].get<std::string>()));
  }
 }
 // Records without the new fields are untouched.
 json legacy={{"config_overrides",{{"x","1"}}},{"name","client"}};
 const auto original=legacy;
 nvhttp::state_policy::drop_unusable_override_profiles(legacy);
 CHECK(legacy==original);
 // Property-tree writers encode an empty object as a string.
 json encoded={{"override_profiles",{{"Empty",""},{"Filled",{{"x","1"}}}}},{"active_override_profile","Empty"}};
 nvhttp::state_policy::drop_unusable_override_profiles(encoded);
 CHECK(encoded["override_profiles"]["Empty"].is_object() && encoded["override_profiles"]["Empty"].empty() && encoded["active_override_profile"]=="Empty");
 json empty_collection={{"override_profiles",""},{"active_override_profile","Empty"}};
 nvhttp::state_policy::drop_unusable_override_profiles(empty_collection);
 CHECK(empty_collection["override_profiles"].is_object() && !empty_collection.contains("active_override_profile"));
}
} // namespace nvhttp
int main() {
 nvhttp::test_mutation();
 nvhttp::test_failed_save();
 nvhttp::test_guards();
 nvhttp::test_write_through();
 nvhttp::test_round_trip_and_load();
 nvhttp::test_validator_drop();
 std::cout << "production client override profile tests passed\n";
}
'''
for key,value in sources.items():
 code=code.replace('@@'+key+'@@',value)
with tempfile.TemporaryDirectory(prefix='client-override-profiles-') as tmp:
 p=Path(tmp);(p/'test.cpp').write_text(code)
 includes=[flag for group in args.json_include for directory in group.split(';') if directory for flag in ['-I',directory]]
 subprocess.run([args.compiler,'-std=c++23','-DNDEBUG','-O2','-Wall','-Wextra','-Werror',*includes,str(p/'test.cpp'),'-o',str(p/'test')],check=True)
 subprocess.run([str(p/'test')],check=True)
