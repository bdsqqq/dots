{ pkgs, ... }:

let
  # jovian's steamos-manager ships a legion-go-series.toml that hands steam the
  # lenovo-wmi-gamezone platform profile (suggested default "custom") and tdp
  # through firmware attributes. when steam starts it applies those, overriding
  # the profile the legion-power-profile@ services own. this copy keeps device
  # identity and gpu/input support but leaves out the performance_profile and
  # tdp_limit sections, so steam has no power controls to apply.
  deviceConfig = pkgs.writeText "steamos-manager-legion-go-2.toml" ''
    [[device]]
    dmi.sys_vendor = "LENOVO"
    dmi.product_name = "83N0"
    device = "legion_go_2"
    variant = "83N0"
    friendly_name = "Legion Go 2"

    [gpu_performance]
    driver = "amdgpu"

    [gpu_power_profile]
    driver = "amdgpu"

    [inputplumber]
    target_devices = ["deck-uhid", "keyboard", "mouse"]
  '';
  steamosManager = "${pkgs.jovianPackages.steamos-manager}/lib/steamos-manager";
in
{
  systemd.services.steamos-manager.serviceConfig.ExecStart = [
    ""
    "${steamosManager} -r --device-config ${deviceConfig}"
  ];
  systemd.user.services.steamos-manager.serviceConfig.ExecStart = [
    ""
    "${steamosManager} --device-config ${deviceConfig}"
  ];
}
