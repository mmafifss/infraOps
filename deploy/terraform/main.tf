terraform {
  required_version = ">= 1.6.0"
  required_providers {
    proxmox = {
      source  = "bpg/proxmox"
      version = "~> 0.66"
    }
  }
}

variable "proxmox_endpoint" { type = string }
variable "proxmox_api_token" {
  type      = string
  sensitive = true
}
variable "node_name" {
  type    = string
  default = "pve1"
}

provider "proxmox" {
  endpoint  = var.proxmox_endpoint
  api_token = var.proxmox_api_token
  insecure  = false
}

resource "proxmox_virtual_environment_vm" "infraops_vm" {
  name      = "infraops-hub-01"
  node_name = var.node_name
  cpu { cores = 2 }
  memory { dedicated = 4096 }
  disk {
    datastore_id = "local-lvm"
    size         = 40
  }
  network_device { bridge = "vmbr0" }
}
